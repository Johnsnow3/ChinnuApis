const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const syncScriptPath = path.resolve(__dirname, "../../scripts/sync-upstream.cjs");
const { isProtectedPath, verifyOwnership } = require(syncScriptPath);

function runGit(cwd, args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function setupGitFixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "chinnuapis-sync-test-"));
  const upstreamBare = path.join(base, "upstream.git");
  const upstreamWork = path.join(base, "upstream-work");
  const originBare = path.join(base, "origin.git");
  const chinnuWork = path.join(base, "chinnu-work");

  runGit(base, ["init", "--bare", "--initial-branch=main", upstreamBare]);
  runGit(base, ["clone", upstreamBare, upstreamWork]);
  runGit(upstreamWork, ["config", "user.name", "Upstream Author"]);
  runGit(upstreamWork, ["config", "user.email", "upstream@example.com"]);

  fs.mkdirSync(path.join(upstreamWork, "providers/demo"), { recursive: true });
  fs.writeFileSync(path.join(upstreamWork, "manifest.json"), JSON.stringify([{ value: "demo", version: "1.0" }], null, 2));
  fs.writeFileSync(path.join(upstreamWork, "urls.json"), JSON.stringify({ Demo: { url: "https://demo.v1" } }, null, 2));
  fs.writeFileSync(path.join(upstreamWork, "providers/demo/catalog.ts"), `export const catalog = [{ title: "All", filter: "/" }];\n`);
  runGit(upstreamWork, ["add", "."]);
  runGit(upstreamWork, ["commit", "-m", "initial upstream"]);
  runGit(upstreamWork, ["push", "-u", "origin", "main"]);

  runGit(base, ["init", "--bare", "--initial-branch=main", originBare]);
  runGit(base, ["clone", upstreamBare, chinnuWork]);
  runGit(chinnuWork, ["config", "user.name", "ChinnuApis Dev"]);
  runGit(chinnuWork, ["config", "user.email", "dev@example.com"]);
  runGit(chinnuWork, ["remote", "rename", "origin", "upstream"]);
  runGit(chinnuWork, ["remote", "add", "origin", originBare]);

  // Add ChinnuApis-owned custom files on top of upstream commit
  for (const rel of [
    "src/server.ts",
    "src/app.ts",
    "tsconfig.server.json",
    ".env.example",
    "scripts/sync-upstream.cjs",
    ".github/workflows/sync-upstream.yml",
    "docs/UPSTREAM_SYNC.md",
  ]) {
    const target = path.join(chinnuWork, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, `// ChinnuApis owned: ${rel}\n`);
  }
  runGit(chinnuWork, ["add", "."]);
  runGit(chinnuWork, ["commit", "-m", "feat: add ChinnuApis API layer"]);
  runGit(chinnuWork, ["push", "-u", "origin", "main"]);

  return {
    base,
    upstreamBare,
    upstreamWork,
    originBare,
    chinnuWork,
    cleanup: () => fs.rmSync(base, { recursive: true, force: true }),
  };
}

test("Protected path classification and repository ownership verification work accurately", () => {
  assert.equal(isProtectedPath("src/server.ts"), true);
  assert.equal(isProtectedPath("tests/api/api-endpoints.test.cjs"), true);
  assert.equal(isProtectedPath("docs/UPSTREAM_SYNC.md"), true);
  assert.equal(isProtectedPath(".github/workflows/sync-upstream.yml"), true);
  assert.equal(isProtectedPath("providers/vega/posts.ts"), false);
  assert.equal(isProtectedPath("manifest.json"), false);
  assert.equal(isProtectedPath("urls.json"), false);

  const res = verifyOwnership(path.resolve(__dirname, "../.."));
  assert.equal(res.ok, true);
});

test("Upstream sync imports new providers, fixes, manifest, and urls while preserving ChinnuApis code", () => {
  const fx = setupGitFixture();
  try {
    // 1. Simulate upstream push with new provider, fix, manifest bump, and urls update
    fs.mkdirSync(path.join(fx.upstreamWork, "providers/newProv"), { recursive: true });
    fs.writeFileSync(path.join(fx.upstreamWork, "providers/newProv/catalog.ts"), `export const catalog = [];\n`);
    fs.writeFileSync(path.join(fx.upstreamWork, "providers/demo/catalog.ts"), `export const catalog = [{ title: "Updated", filter: "/new" }];\n`);
    fs.writeFileSync(
      path.join(fx.upstreamWork, "manifest.json"),
      JSON.stringify(
        [
          { value: "demo", version: "1.1" },
          { value: "newProv", version: "1.0" },
        ],
        null,
        2,
      ),
    );
    fs.writeFileSync(path.join(fx.upstreamWork, "urls.json"), JSON.stringify({ Demo: { url: "https://demo.v2" } }, null, 2));
    runGit(fx.upstreamWork, ["add", "."]);
    runGit(fx.upstreamWork, ["commit", "-m", "feat: add newProv and update demo"]);
    runGit(fx.upstreamWork, ["push", "origin", "main"]);
    const upstreamHead = runGit(fx.upstreamWork, ["rev-parse", "HEAD"]);

    // 2. Execute sync script in ChinnuApis clone
    const out = execFileSync(process.execPath, [syncScriptPath], {
      cwd: fx.chinnuWork,
      env: {
        ...process.env,
        UPSTREAM_URL: fx.upstreamBare,
        TARGET_BRANCH: "main",
      },
      encoding: "utf8",
    });

    const parsed = JSON.parse(out);
    assert.equal(parsed.status, "merged");
    assert.equal(parsed.upstreamBranch, "main");
    assert.equal(parsed.upstreamSha, upstreamHead);
    assert.equal(parsed.syncBranch, "automation/sync-vega-upstream");

    // Verify upstream updates landed AND ChinnuApis custom code stayed untouched
    assert.equal(fs.existsSync(path.join(fx.chinnuWork, "providers/newProv/catalog.ts")), true);
    assert.match(fs.readFileSync(path.join(fx.chinnuWork, "urls.json"), "utf8"), /demo\.v2/);
    assert.match(fs.readFileSync(path.join(fx.chinnuWork, "manifest.json"), "utf8"), /newProv/);
    assert.match(fs.readFileSync(path.join(fx.chinnuWork, "src/server.ts"), "utf8"), /ChinnuApis owned/);

    // Verify running again after main merges reports up_to_date
    runGit(fx.chinnuWork, ["checkout", "main"]);
    runGit(fx.chinnuWork, ["merge", "--ff-only", "automation/sync-vega-upstream"]);
    runGit(fx.chinnuWork, ["push", "origin", "main"]);

    const out2 = execFileSync(process.execPath, [syncScriptPath], {
      cwd: fx.chinnuWork,
      env: {
        ...process.env,
        UPSTREAM_URL: fx.upstreamBare,
        TARGET_BRANCH: "main",
      },
      encoding: "utf8",
    });
    assert.equal(JSON.parse(out2).status, "up_to_date");

    // 3. Simulate conflict without touching main or overwriting custom files
    fs.writeFileSync(path.join(fx.chinnuWork, "urls.json"), JSON.stringify({ Demo: { url: "https://local-conflict" } }, null, 2));
    runGit(fx.chinnuWork, ["add", "urls.json"]);
    runGit(fx.chinnuWork, ["commit", "-m", "local conflict edit"]);
    runGit(fx.chinnuWork, ["push", "origin", "main"]);
    const mainBeforeConflict = runGit(fx.chinnuWork, ["rev-parse", "main"]);

    fs.writeFileSync(path.join(fx.upstreamWork, "urls.json"), JSON.stringify({ Demo: { url: "https://upstream-v3" } }, null, 2));
    runGit(fx.upstreamWork, ["add", "urls.json"]);
    runGit(fx.upstreamWork, ["commit", "-m", "upstream v3"]);
    runGit(fx.upstreamWork, ["push", "origin", "main"]);

    let conflictExit = 0;
    let conflictStderr = "";
    try {
      execFileSync(process.execPath, [syncScriptPath], {
        cwd: fx.chinnuWork,
        env: {
          ...process.env,
          UPSTREAM_URL: fx.upstreamBare,
          TARGET_BRANCH: "main",
        },
        encoding: "utf8",
      });
    } catch (err) {
      conflictExit = err.status;
      conflictStderr = err.stderr?.toString() || "";
    }

    assert.equal(conflictExit, 2);
    const conflictJson = JSON.parse(conflictStderr);
    assert.equal(conflictJson.status, "conflict");
    assert.ok(conflictJson.conflicts.includes("urls.json"));

    // Main branch remains completely untouched and ChinnuApis files remain intact
    assert.equal(runGit(fx.chinnuWork, ["rev-parse", "origin/main"]), mainBeforeConflict);
    assert.equal(fs.existsSync(path.join(fx.chinnuWork, "src/server.ts")), true);
  } finally {
    fx.cleanup();
  }
});
