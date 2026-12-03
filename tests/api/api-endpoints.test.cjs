const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createApp } = require("../../dist-server/app");
const { loadConfig } = require("../../dist-server/config/env");
const { createLogger } = require("../../dist-server/services/logger");

function createFixtureWorkspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chinnuapis-fixture-"));
  const manifest = [
    {
      display_name: "WorkingFixture",
      value: "workingFixture",
      version: "1.2.3",
      type: "global",
      disabled: false,
    },
    {
      display_name: "DisabledFixture",
      value: "disabledFixture",
      version: "1.0.0",
      type: "india",
      disabled: true,
    },
    {
      display_name: "WebViewFixture",
      value: "webViewFixture",
      version: "1.0.0",
      type: "global",
      disabled: false,
    },
    {
      display_name: "SlowFixture",
      value: "slowFixture",
      version: "1.0.0",
      type: "global",
      disabled: false,
    },
    {
      display_name: "BrokenFixture",
      value: "brokenFixture",
      version: "1.0.0",
      type: "global",
      disabled: false,
    },
  ];

  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
  fs.writeFileSync(path.join(dir, "urls.json"), JSON.stringify({ WorkingFixture: { url: "https://example.com" } }));

  const writeModule = (provider, modName, code) => {
    const pDir = path.join(dir, "dist", provider);
    fs.mkdirSync(pDir, { recursive: true });
    fs.writeFileSync(path.join(pDir, `${modName}.js`), code);
  };

  // Working provider exercising catalog, genres, posts, search, meta, episodes, stream (incl. DRM + cookies)
  writeModule(
    "workingFixture",
    "catalog",
    `exports.catalog = async ({ providerContext }) => {
      await providerContext.kvStore.set("lastCatalogFetch", "ok");
      return [{ title: "Popular", filter: "/popular" }];
    };
    exports.genres = [{ title: "Action", filter: "/action" }];`,
  );
  writeModule(
    "workingFixture",
    "posts",
    `exports.getPosts = async ({ filter, page }) => [
      { title: "Demo Movie", link: "/movie/1", image: "https://img.example.com/1.jpg", tag: filter + ":" + page }
    ];
    exports.getSearchPosts = async ({ searchQuery, page }) => [
      { title: "Search: " + searchQuery, link: "/movie/2", image: "https://img.example.com/2.jpg", tag: "p" + page }
    ];`,
  );
  writeModule(
    "workingFixture",
    "meta",
    `exports.getMeta = async ({ link }) => ({
      title: "Demo Show",
      image: "https://img.example.com/show.jpg",
      synopsis: "Demo synopsis for " + link,
      imdbId: "tt1234567",
      type: "series",
      linkList: [{ title: "Season 1", episodesLink: "/season/1" }]
    });`,
  );
  writeModule(
    "workingFixture",
    "episodes",
    `exports.getEpisodes = async ({ url }) => [
      { title: "Episode 1", link: url + "/ep1" }
    ];`,
  );
  writeModule(
    "workingFixture",
    "stream",
    `exports.getStream = async ({ link, isDownload }) => {
      const list = [
        {
          server: "ClearKey DASH",
          link: "https://cdn.example.com/drm.mpd?token=signed",
          type: "mpd",
          drm: {
            type: "clearkey",
            clearKeys: { "00112233445566778899aabbccddeeff": "ffeeddccbbaa99887766554433221100" },
            headers: { Authorization: "Bearer secret-license-token" }
          }
        },
        {
          server: "Direct MP4",
          link: "https://cdn.example.com/video.mp4?for=" + encodeURIComponent(link),
          type: "mp4",
          quality: "1080",
          headers: { Referer: "https://cdn.example.com/", Cookie: "secret_session=abc" }
        }
      ];
      return isDownload ? list.filter(s => !s.drm) : list;
    };`,
  );

  // Disabled provider
  writeModule("disabledFixture", "catalog", `exports.catalog = [{ title: "X", filter: "/x" }];`);

  // WebView-requiring provider
  writeModule(
    "webViewFixture",
    "posts",
    `exports.getPosts = async () => { throw new Error("Zeefliz: Cloudflare verification requires an app with WebView support"); };`,
  );

  // Slow provider for timeout test
  writeModule(
    "slowFixture",
    "posts",
    `exports.getPosts = async () => new Promise((resolve) => setTimeout(() => resolve([]), 5000));`,
  );

  // Upstream failure provider
  writeModule(
    "brokenFixture",
    "posts",
    `exports.getPosts = async () => { throw new Error("Upstream HTTP 503 with token=leaked_value"); };`,
  );

  // Provider using openWebView fallback that hits Cloudflare 403 and throws generic HTTP 403 error
  fs.mkdirSync(path.join(dir, "providers", "cfFixture"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "providers", "cfFixture", "posts.ts"),
    `export const getPosts = async ({ providerContext }: any) => { return providerContext.openWebView; };`,
  );
  manifest.push({
    display_name: "CloudflareFixture",
    value: "cfFixture",
    version: "1.0.0",
    type: "global",
    disabled: false,
  });
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
  writeModule(
    "cfFixture",
    "posts",
    `exports.getPosts = async ({ providerContext }) => {
      try {
        await providerContext.axios.get("https://cf-challenge.example.com/");
      } catch (err) {
        throw new Error("CloudflareFixture posts failed: HTTP 403");
      }
    };`,
  );

  return dir;
}

async function startFixtureServer(envOverrides = {}, useRealRepo = false, extraDeps = {}) {
  const fixtureDir = useRealRepo ? process.cwd() : createFixtureWorkspace();
  const config = loadConfig({
    NODE_ENV: "test",
    PORT: "3000",
    REQUEST_TIMEOUT_MS: "1000",
    RATE_LIMIT_WINDOW_MS: "60000",
    RATE_LIMIT_MAX_REQUESTS: "100",
    LOG_LEVEL: "error",
    ...envOverrides,
  });
  const container = createApp({
    rootDir: fixtureDir,
    config,
    logger: createLogger("error", true),
    checkDns: false,
    ...extraDeps,
  });

  const server = await new Promise((resolve) => {
    const s = container.app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return {
    baseUrl,
    container,
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      if (!useRealRepo) {
        fs.rmSync(fixtureDir, { recursive: true, force: true });
      }
    },
  };
}

test("ChinnuApis general, discovery, OpenAPI, and provider operation endpoints work end to end", async () => {
  const srv = await startFixtureServer({ CORS_ORIGINS: "https://chinnuverse.example.com" });
  try {
    // 1. Root
    const rootRes = await fetch(`${srv.baseUrl}/`);
    assert.equal(rootRes.status, 200);
    const rootJson = await rootRes.json();
    assert.equal(rootJson.name, "ChinnuApis");
    assert.equal(rootJson.tagline, "Powering Your Cinema. Your Universe.");
    assert.equal(rootJson.documentation, "/docs");
    assert.equal(rootJson.health, "/health");

    // 2. Health
    const healthRes = await fetch(`${srv.baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.service, "ChinnuApis");
    assert.equal(healthJson.status, "ok");
    assert.equal(healthJson.kvStore.backend, "memory");
    assert.equal(healthJson.providers.total, 6);

    // 3. OpenAPI JSON & Swagger UI
    const openapiRes = await fetch(`${srv.baseUrl}/openapi.json`);
    assert.equal(openapiRes.status, 200);
    const openapiJson = await openapiRes.json();
    assert.equal(openapiJson.info.title, "ChinnuApis Developer Documentation");
    const docsRes = await fetch(`${srv.baseUrl}/docs/`);
    assert.equal(docsRes.status, 200);
    const docsHtml = await docsRes.text();
    assert.match(docsHtml, /ChinnuApis Developer Documentation/);

    // 4. Provider listing & details
    const listRes = await fetch(`${srv.baseUrl}/api/v1/providers?enabled=true`);
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    assert.equal(listJson.count, 5);

    const detailRes = await fetch(`${srv.baseUrl}/api/v1/providers/workingFixture`);
    assert.equal(detailRes.status, 200);
    const detailJson = await detailRes.json();
    assert.equal(detailJson.provider.capabilities.episodes, true);

    // 5. Catalog + caching
    const cat1 = await (await fetch(`${srv.baseUrl}/api/v1/providers/workingFixture/catalog`)).json();
    assert.equal(cat1.success, true);
    assert.equal(cat1.cached, false);
    assert.equal(cat1.data[0].title, "Popular");
    const cat2 = await (await fetch(`${srv.baseUrl}/api/v1/providers/workingFixture/catalog`)).json();
    assert.equal(cat2.cached, true);

    // 6. Genres
    const genresJson = await (await fetch(`${srv.baseUrl}/api/v1/providers/workingFixture/genres`)).json();
    assert.equal(genresJson.data[0].title, "Action");

    // 7. Posts
    const postsJson = await (
      await fetch(`${srv.baseUrl}/api/v1/providers/workingFixture/posts?filter=/popular&page=2`)
    ).json();
    assert.equal(postsJson.data[0].tag, "/popular:2");

    // 8. Search
    const searchJson = await (
      await fetch(`${srv.baseUrl}/api/v1/providers/workingFixture/search?q=inception`)
    ).json();
    assert.equal(searchJson.data[0].title, "Search: inception");

    // 9. Meta
    const metaJson = await (
      await fetch(`${srv.baseUrl}/api/v1/providers/workingFixture/meta?link=/movie/1`)
    ).json();
    assert.equal(metaJson.data.imdbId, "tt1234567");

    // 10. Episodes
    const epJson = await (
      await fetch(`${srv.baseUrl}/api/v1/providers/workingFixture/episodes?url=/season/1`)
    ).json();
    assert.equal(epJson.data[0].link, "/season/1/ep1");

    // 11. Stream resolution (playback vs download DRM omission + secret header stripping + never cached)
    const streamPlay = await (
      await fetch(`${srv.baseUrl}/api/v1/providers/workingFixture/stream?link=/season/1/ep1&type=series`)
    ).json();
    assert.equal(streamPlay.cached, false);
    assert.equal(streamPlay.data.length, 2);
    assert.equal(streamPlay.data[0].drm.type, "clearkey");
    assert.equal(streamPlay.data[0].drm.headers, undefined);
    assert.equal(streamPlay.data[1].headers.Referer, "https://cdn.example.com/");
    assert.equal(streamPlay.data[1].headers.Cookie, undefined);

    const streamDownload = await (
      await fetch(`${srv.baseUrl}/api/v1/providers/workingFixture/stream?link=/season/1/ep1&download=true`)
    ).json();
    assert.equal(streamDownload.data.length, 1);
    assert.equal(streamDownload.data[0].server, "Direct MP4");

    // 12. Provider status reflects operational status after execution
    const statusJson = await (
      await fetch(`${srv.baseUrl}/api/v1/providers/workingFixture/status`)
    ).json();
    assert.equal(statusJson.status.status, "operational");

    // 13. CORS allowlist allows listed origin and blocks unlisted origin
    const corsOk = await fetch(`${srv.baseUrl}/`, {
      headers: { Origin: "https://chinnuverse.example.com" },
    });
    assert.equal(corsOk.headers.get("access-control-allow-origin"), "https://chinnuverse.example.com");

    const corsBad = await fetch(`${srv.baseUrl}/`, {
      headers: { Origin: "https://evil.example.net" },
    });
    assert.equal(corsBad.status, 403);
  } finally {
    await srv.close();
  }
});

test("ChinnuApis error handling covers invalid providers, validation, timeouts, WebView, SSRF, auth, and rate limits", async () => {
  const srv = await startFixtureServer({
    API_AUTH_ENABLED: "true",
    API_KEY: "super-secret-chinnu-key",
    RATE_LIMIT_MAX_REQUESTS: "8",
    RATE_LIMIT_WINDOW_MS: "60000",
    REQUEST_TIMEOUT_MS: "1000",
  });

  const authHeaders = { "X-API-Key": "super-secret-chinnu-key" };

  try {
    // Health remains public even with auth enabled
    const healthRes = await fetch(`${srv.baseUrl}/health`);
    assert.equal(healthRes.status, 200);

    // Unauthorized without key
    const unauthRes = await fetch(`${srv.baseUrl}/api/v1/providers`);
    assert.equal(unauthRes.status, 401);

    // Invalid provider (404) & disabled provider (403)
    const notFound = await fetch(`${srv.baseUrl}/api/v1/providers/nonExistent`, { headers: authHeaders });
    assert.equal(notFound.status, 404);
    assert.equal((await notFound.json()).error.code, "PROVIDER_NOT_FOUND");

    const disabledRes = await fetch(`${srv.baseUrl}/api/v1/providers/disabledFixture/catalog`, { headers: authHeaders });
    assert.equal(disabledRes.status, 403);
    assert.equal((await disabledRes.json()).error.code, "PROVIDER_DISABLED");

    // Invalid parameters (400)
    const badSearch = await fetch(`${srv.baseUrl}/api/v1/providers/workingFixture/search?q=`, { headers: authHeaders });
    assert.equal(badSearch.status, 400);

    // SSRF in meta link blocked (403)
    const ssrfMeta = await fetch(
      `${srv.baseUrl}/api/v1/providers/workingFixture/meta?link=${encodeURIComponent("http://169.254.169.254/latest/meta-data/")}`,
      { headers: authHeaders },
    );
    assert.equal(ssrfMeta.status, 403);
    assert.equal((await ssrfMeta.json()).error.code, "SSRF_BLOCKED");

    // WebView capability error (501 UNSUPPORTED_CAPABILITY)
    const webViewRes = await fetch(`${srv.baseUrl}/api/v1/providers/webViewFixture/posts`, { headers: authHeaders });
    assert.equal(webViewRes.status, 501);
    assert.equal((await webViewRes.json()).error.code, "UNSUPPORTED_CAPABILITY");

    // Upstream failure redacts secrets (502)
    const upstreamErr = await fetch(`${srv.baseUrl}/api/v1/providers/brokenFixture/posts`, { headers: authHeaders });
    assert.equal(upstreamErr.status, 502);
    const upstreamErrJson = await upstreamErr.json();
    assert.equal(upstreamErrJson.error.code, "UPSTREAM_ERROR");
    assert.ok(!upstreamErrJson.error.message.includes("leaked_value"));

    // Timeout (504)
    const timeoutRes = await fetch(`${srv.baseUrl}/api/v1/providers/slowFixture/posts`, { headers: authHeaders });
    assert.equal(timeoutRes.status, 504);
    assert.equal((await timeoutRes.json()).error.code, "PROVIDER_TIMEOUT");

    // Rate limiting (429) on next requests
    let got429 = false;
    for (let i = 0; i < 5; i++) {
      const r = await fetch(`${srv.baseUrl}/api/v1/providers`, { headers: authHeaders });
      if (r.status === 429) {
        got429 = true;
        break;
      }
    }
    assert.equal(got429, true);
  } finally {
    await srv.close();
  }
});

test("Provider concurrency limit protects runtime from overload (503 SERVICE_BUSY)", async () => {
  const srv = await startFixtureServer({
    PROVIDER_CONCURRENCY_LIMIT: "1",
    REQUEST_TIMEOUT_MS: "2000",
  });
  try {
    const p1 = fetch(`${srv.baseUrl}/api/v1/providers/slowFixture/posts`);
    await new Promise((r) => setTimeout(r, 30));
    const p2 = await fetch(`${srv.baseUrl}/api/v1/providers/workingFixture/catalog`);
    assert.equal(p2.status, 503);
    assert.equal((await p2.json()).error.code, "SERVICE_BUSY");
    const r1 = await p1;
    assert.equal(r1.status, 504);
  } finally {
    await srv.close();
  }
});

test("Cloudflare 403 challenge on WebView-capable provider maps to 501 UNSUPPORTED_CAPABILITY even after generic error wrapping", async () => {
  const srv = await startFixtureServer({}, false, {
    axiosTransport: async (config) => ({
      status: 403,
      statusText: "Forbidden",
      headers: { "cf-mitigated": "challenge" },
      data: "<title>Just a moment...</title>",
      config,
      request: {},
    }),
  });
  try {
    const res = await fetch(`${srv.baseUrl}/api/v1/providers/cfFixture/posts`);
    assert.equal(res.status, 501);
    const body = await res.json();
    assert.equal(body.error.code, "UNSUPPORTED_CAPABILITY");
  } finally {
    await srv.close();
  }
});

test("Real built repository loads all 73 manifest providers and serves catalog via REST API", async () => {
  const srv = await startFixtureServer({}, true);
  try {
    const res = await fetch(`${srv.baseUrl}/api/v1/providers`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.count, 73);

    const iaCat = await fetch(`${srv.baseUrl}/api/v1/providers/internetArchive/catalog`);
    assert.equal(iaCat.status, 200);
    const iaCatJson = await iaCat.json();
    assert.ok(Array.isArray(iaCatJson.data) && iaCatJson.data.length > 0);
  } finally {
    await srv.close();
  }
});

test("NetMirror coordinator shares sibling session keys cleanly and provides timeout headroom", async () => {
  const { MemoryKVStore } = require("../../dist-server/storage/memory-kv-store");
  const { NetMirrorSessionCoordinator } = require("../../dist-server/core/netmirror-session");

  const kv = new MemoryKVStore();
  let homeCalls = 0;
  let verifyCalls = 0;
  const coord = new NetMirrorSessionCoordinator({
    kvStore: kv,
    urlsJsonPath: "urls.json",
    checkDns: false,
    axiosTransport: async (cfg) => {
      if (cfg.url.includes("/mobile/home")) {
        homeCalls++;
        return {
          status: 200,
          statusText: "OK",
          headers: { "set-cookie": ["addhash=abc%3A%3Adef%3A%3A1796274221%3A%3Ani"] },
          data: '<div data-addhash="abc::def::1796274221::ni"></div>',
          config: cfg,
          request: {},
        };
      }
      if (cfg.url.includes("userver.")) {
        return { status: 200, statusText: "OK", headers: {}, data: "", config: cfg, request: {} };
      }
      if (cfg.url.includes("/mobile/verify2.php")) {
        verifyCalls++;
        return {
          status: 200,
          statusText: "OK",
          headers: {
            "set-cookie": [
              "t_hash_t=verifiedhash%3A%3A111%3A%3A1999999999%3A%3Ani%3A%3Am; path=/",
            ],
          },
          data: { c: "y", statusup: "All Done" },
          config: cfg,
          request: {},
        };
      }
      return { status: 404, statusText: "Not Found", headers: {}, data: "", config: cfg, request: {} };
    },
  });

  assert.equal(coord.effectiveTimeoutMs("netflixMirror", 30000), 55000);
  assert.equal(coord.effectiveTimeoutMs("primeMirror", 30000), 55000);
  assert.equal(coord.effectiveTimeoutMs("disneyMirror", 30000), 55000);
  assert.equal(coord.effectiveTimeoutMs("netflixMirror", 1000), 1000);
  assert.equal(coord.effectiveTimeoutMs("internetArchive", 30000), 30000);

  // Concurrent ensureSession calls coalesce into one single-flight unlock
  const [tok1, tok2] = await Promise.all([
    coord.ensureSession("netflixMirror"),
    coord.ensureSession("primeMirror"),
  ]);
  assert.equal(tok1, "verifiedhash::111::1999999999::ni::m");
  assert.equal(tok2, tok1);
  assert.equal(homeCalls, 1);
  assert.equal(verifyCalls, 1);

  // Sibling mirror disneyMirror sees the shared session token immediately
  const disneyKv = coord.scopedKvForProvider("disneyMirror");
  assert.equal(await disneyKv.get("t_hash_t"), tok1);

  // Unrelated providers remain completely isolated
  assert.equal(await kv.scope("youtube").get("t_hash_t"), undefined);
  coord.stop();
});
