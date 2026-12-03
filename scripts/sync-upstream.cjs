#!/usr/bin/env node
/**
 * ChinnuApis safe upstream synchronization helper.
 * Preserves ChinnuApis-owned files, discovers branches dynamically,
 * performs real Git merges (--no-ff), and never force-pushes the default branch.
 */
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const UPSTREAM_REMOTE = process.env.UPSTREAM_REMOTE || "upstream";
const UPSTREAM_URL =
  process.env.UPSTREAM_URL || "https://github.com/Zenda-Cross/vega-providers.git";
const ORIGIN_REMOTE = process.env.ORIGIN_REMOTE || "origin";
const SYNC_BRANCH = process.env.SYNC_BRANCH || "automation/sync-vega-upstream";

const CHINNUAPIS_OWNED_PREFIXES = [
  "src/",
  "tests/api/",
  "scripts/sync-upstream.cjs",
  "tsconfig.server.json",
  "railway.json",
  ".env.example",
  ".github/workflows/sync-upstream.yml",
  ".github/workflows/chinnuapis-ci.yml",
  "docs/API_DOCUMENTATION.md",
  "docs/PROVIDER_CAPABILITIES.md",
  "docs/RAILWAY_DEPLOYMENT.md",
  "docs/UPSTREAM_SYNC.md",
];

const REQUIRED_OWNED_FILES = [
  "src/server.ts",
  "src/app.ts",
  "tsconfig.server.json",
  ".env.example",
  "scripts/sync-upstream.cjs",
  ".github/workflows/sync-upstream.yml",
  "docs/UPSTREAM_SYNC.md",
];

function git(args, options = {}) {
  return execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  }).trim();
}

function tryGit(args) {
  try {
    return { ok: true, out: git(args) };
  } catch (error) {
    return {
      ok: false,
      out: (error.stdout || "").toString().trim(),
      err: (error.stderr || error.message || "").toString().trim(),
    };
  }
}

function isProtectedPath(filePath) {
  const normalized = filePath.replace(/\\/g, "/");
  return CHINNUAPIS_OWNED_PREFIXES.some((prefix) =>
    prefix.endsWith("/") ? normalized.startsWith(prefix) : normalized === prefix,
  );
}

function discoverRemoteDefaultBranch(remoteName, fallback = "main") {
  const symref = tryGit(["ls-remote", "--symref", remoteName, "HEAD"]);
  if (symref.ok) {
    const match = symref.out.match(/ref:\s+refs\/heads\/([^\s]+)\s+HEAD/);
    if (match?.[1]) return match[1];
  }

  const originHead = tryGit(["symbolic-ref", `refs/remotes/${remoteName}/HEAD`]);
  if (originHead.ok) {
    const prefix = `refs/remotes/${remoteName}/`;
    if (originHead.out.startsWith(prefix)) {
      return originHead.out.slice(prefix.length);
    }
  }

  for (const candidate of [fallback, "main", "master"]) {
    const check = tryGit(["rev-parse", "--verify", `refs/remotes/${remoteName}/${candidate}`]);
    if (check.ok) return candidate;
  }

  return fallback;
}

function writeOutput(key, value) {
  const outputPath = process.env.GITHUB_OUTPUT;
  if (!outputPath) return;
  const serialized = String(value ?? "");
  if (serialized.includes("\n")) {
    const delimiter = `CHINNU_EOF_${Date.now()}_${Math.random().toString(16).slice(2)}`;
    fs.appendFileSync(outputPath, `${key}<<${delimiter}\n${serialized}\n${delimiter}\n`);
  } else {
    fs.appendFileSync(outputPath, `${key}=${serialized}\n`);
  }
}

function verifyOwnership(repoRoot = process.cwd()) {
  const missing = REQUIRED_OWNED_FILES.filter(
    (rel) => !fs.existsSync(path.join(repoRoot, rel)),
  );
  if (missing.length > 0) {
    throw new Error(
      `ChinnuApis ownership integrity check failed. Missing files: ${missing.join(", ")}`,
    );
  }
  return { ok: true, verified: REQUIRED_OWNED_FILES.length };
}

function ensureUpstreamRemote() {
  const existing = tryGit(["remote", "get-url", UPSTREAM_REMOTE]);
  if (!existing.ok) {
    git(["remote", "add", UPSTREAM_REMOTE, UPSTREAM_URL]);
  } else if (existing.out !== UPSTREAM_URL && !process.env.KEEP_UPSTREAM_URL) {
    git(["remote", "set-url", UPSTREAM_REMOTE, UPSTREAM_URL]);
  }
}

function runSync() {
  const args = new Set(process.argv.slice(2));
  if (args.has("--verify-ownership")) {
    const result = verifyOwnership();
    console.log(JSON.stringify(result));
    return;
  }

  ensureUpstreamRemote();
  git(["fetch", UPSTREAM_REMOTE, "--prune", "--tags"]);

  const upstreamBranch =
    process.env.UPSTREAM_BRANCH || discoverRemoteDefaultBranch(UPSTREAM_REMOTE, "main");
  const targetBranch =
    process.env.TARGET_BRANCH ||
    tryGit(["symbolic-ref", "--short", "HEAD"]).out ||
    discoverRemoteDefaultBranch(ORIGIN_REMOTE, "main");

  const upstreamRef = `refs/remotes/${UPSTREAM_REMOTE}/${upstreamBranch}`;
  const baseRef = tryGit(["rev-parse", "--verify", `refs/remotes/${ORIGIN_REMOTE}/${targetBranch}`]).ok
    ? `refs/remotes/${ORIGIN_REMOTE}/${targetBranch}`
    : targetBranch;

  const upstreamSha = git(["rev-parse", upstreamRef]);
  const baseSha = git(["rev-parse", baseRef]);
  const upstreamSubject = tryGit(["log", "-1", "--format=%s", upstreamSha]).out || "";

  writeOutput("upstream_branch", upstreamBranch);
  writeOutput("target_branch", targetBranch);
  writeOutput("upstream_sha", upstreamSha);
  writeOutput("base_sha", baseSha);
  writeOutput("upstream_subject", upstreamSubject);
  writeOutput("sync_branch", SYNC_BRANCH);

  const alreadyMerged = tryGit(["merge-base", "--is-ancestor", upstreamSha, baseSha]).ok;
  if (alreadyMerged) {
    const summary = {
      status: "up_to_date",
      upstreamBranch,
      targetBranch,
      upstreamSha,
      baseSha,
      upstreamSubject,
    };
    writeOutput("status", "up_to_date");
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  git(["checkout", "-B", SYNC_BRANCH, baseSha]);

  const mergeBase = tryGit(["merge-base", baseSha, upstreamSha]);
  const mergeArgs = ["merge", "--no-ff", "--no-commit"];
  if (!mergeBase.ok) {
    mergeArgs.push("--allow-unrelated-histories");
  }
  mergeArgs.push(upstreamRef);

  const mergeRes = tryGit(mergeArgs);
  const conflictedFiles = tryGit(["diff", "--name-only", "--diff-filter=U"]).out
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);

  if (!mergeRes.ok || conflictedFiles.length > 0) {
    tryGit(["merge", "--abort"]);
    const summary = {
      status: "conflict",
      upstreamBranch,
      targetBranch,
      upstreamSha,
      baseSha,
      syncBranch: SYNC_BRANCH,
      conflicts: conflictedFiles,
      error: mergeRes.err || "Merge conflict detected",
    };
    writeOutput("status", "conflict");
    writeOutput("conflicts", conflictedFiles.join("\n"));
    console.error(JSON.stringify(summary, null, 2));
    process.exitCode = 2;
    return;
  }

  const deletedOrChangedProtected = tryGit([
    "diff",
    "--cached",
    "--name-only",
    "--diff-filter=D",
  ]).out
    .split("\n")
    .map((s) => s.trim())
    .filter((file) => file && isProtectedPath(file));

  if (deletedOrChangedProtected.length > 0) {
    tryGit(["merge", "--abort"]);
    const summary = {
      status: "protected_file_violation",
      upstreamBranch,
      targetBranch,
      upstreamSha,
      baseSha,
      conflicts: deletedOrChangedProtected,
      error: "Upstream merge attempted to delete ChinnuApis-owned files",
    };
    writeOutput("status", "conflict");
    writeOutput("conflicts", deletedOrChangedProtected.join("\n"));
    console.error(JSON.stringify(summary, null, 2));
    process.exitCode = 3;
    return;
  }

  const stagedChanges = tryGit(["diff", "--cached", "--name-only"]).out;
  const shortSha = upstreamSha.slice(0, 7);
  const commitMsg = [
    `chore(sync): merge upstream ${upstreamBranch}@${shortSha}`,
    "",
    `Upstream-Repo: ${UPSTREAM_URL}`,
    `Upstream-Branch: ${upstreamBranch}`,
    `Upstream-SHA: ${upstreamSha}`,
    `ChinnuApis-Base-SHA: ${baseSha}`,
    stagedChanges ? `Files-Changed: ${stagedChanges.split("\n").length}` : "Files-Changed: 0",
  ].join("\n");

  git(["commit", "--allow-empty", "-m", commitMsg]);
  const mergeSha = git(["rev-parse", "HEAD"]);
  verifyOwnership();

  const summary = {
    status: "merged",
    upstreamBranch,
    targetBranch,
    upstreamSha,
    baseSha,
    mergeSha,
    syncBranch: SYNC_BRANCH,
    upstreamSubject,
  };
  writeOutput("status", "merged");
  writeOutput("merge_sha", mergeSha);
  console.log(JSON.stringify(summary, null, 2));
}

if (require.main === module) {
  runSync();
}

module.exports = {
  isProtectedPath,
  discoverRemoteDefaultBranch,
  verifyOwnership,
  CHINNUAPIS_OWNED_PREFIXES,
  REQUIRED_OWNED_FILES,
};
