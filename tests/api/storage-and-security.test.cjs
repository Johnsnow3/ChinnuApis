const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

const { loadConfig } = require("../../dist-server/config/env");
const { MemoryKVStore } = require("../../dist-server/storage/memory-kv-store");
const { UpstashKVStore } = require("../../dist-server/storage/upstash-kv-store");
const { createKVStore } = require("../../dist-server/storage/create-kv-store");
const { redactSecrets, redactStringSecrets } = require("../../dist-server/services/logger");
const {
  assertSafePublicUrl,
  isPrivateOrReservedIp,
  validateOutgoingUrl,
  validateProviderInputLink,
} = require("../../dist-server/services/ssrf-guard");
const { createSafeAxios, createSafeFetch } = require("../../dist-server/core/provider-context");
const { normalizeStreams } = require("../../dist-server/core/response-normalizer");

test("MemoryKVStore supports get/set/delete/keys/clear, missing keys, and TTL expiration", async () => {
  const store = new MemoryKVStore({ maxEntries: 5 });
  assert.equal(await store.get("missing"), undefined);

  await store.set("settings", { quality: "1080", auto: true });
  assert.deepEqual(await store.get("settings"), { quality: "1080", auto: true });

  await store.set("nullVal", null);
  assert.equal(await store.get("nullVal"), null);

  await store.set("shortLived", "temp", 0.05);
  assert.equal(await store.get("shortLived"), "temp");
  await new Promise((r) => setTimeout(r, 70));
  assert.equal(await store.get("shortLived"), undefined);

  assert.equal(await store.delete("settings"), true);
  assert.equal(await store.delete("settings"), false);

  await store.set("k1", 1);
  await store.set("k2", 2);
  assert.deepEqual((await store.keys()).sort(), ["k1", "k2", "nullVal"]);
  await store.clear();
  assert.deepEqual(await store.keys(), []);

  await assert.rejects(
    store.set("tooBig", "x".repeat(600 * 1024)),
    /exceeds maximum allowed size/,
  );
});

test("KVStore enforces strict provider namespace isolation", async () => {
  const rootStore = new MemoryKVStore();
  const providerA = rootStore.scope("providerA");
  const providerB = rootStore.scope("providerB");

  await providerA.set("session", { cookie: "a1" });
  await providerA.set("extra", "alpha");
  await providerB.set("session", { cookie: "b1" });

  assert.deepEqual(await providerA.get("session"), { cookie: "a1" });
  assert.deepEqual(await providerB.get("session"), { cookie: "b1" });
  assert.deepEqual((await providerA.keys()).sort(), ["extra", "session"]);
  assert.deepEqual(await providerB.keys(), ["session"]);

  await providerA.clear();
  assert.deepEqual(await providerA.keys(), []);
  assert.deepEqual(await providerB.get("session"), { cookie: "b1" });
  assert.deepEqual(await providerB.keys(), ["session"]);
});

test("UpstashKVStore works with mocked REST responses and degrades gracefully on outages", async () => {
  const backing = new Map();
  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    assert.equal(init.headers.Authorization, "Bearer test-token-secret");
    const cmd = JSON.parse(init.body);
    const op = cmd[0];
    if (op === "PING") {
      return { ok: true, status: 200, json: async () => ({ result: "PONG" }), text: async () => "PONG" };
    }
    if (op === "GET") {
      return {
        ok: true,
        status: 200,
        json: async () => ({ result: backing.has(cmd[1]) ? backing.get(cmd[1]) : null }),
        text: async () => "",
      };
    }
    if (op === "SET") {
      backing.set(cmd[1], cmd[2]);
      return { ok: true, status: 200, json: async () => ({ result: "OK" }), text: async () => "OK" };
    }
    if (op === "DEL") {
      let deleted = 0;
      for (const k of cmd.slice(1)) {
        if (backing.delete(k)) deleted++;
      }
      return { ok: true, status: 200, json: async () => ({ result: deleted }), text: async () => "" };
    }
    if (op === "SCAN") {
      const prefix = String(cmd[3]).replace(/\*$/, "");
      const matched = Array.from(backing.keys()).filter((k) => k.startsWith(prefix));
      return {
        ok: true,
        status: 200,
        json: async () => ({ result: ["0", matched] }),
        text: async () => "",
      };
    }
    return { ok: false, status: 500, json: async () => ({ error: "bad" }), text: async () => "bad" };
  };

  const store = new UpstashKVStore({
    restUrl: "https://example.upstash.io",
    restToken: "test-token-secret",
    fetchFn: mockFetch,
  });

  const scopedA = store.scope("youtube");
  const scopedB = store.scope("vega");

  await scopedA.set("youtube_visitor_data", "v123", 60);
  await scopedB.set("vega_quickDownload", true);

  assert.equal(await scopedA.get("youtube_visitor_data"), "v123");
  assert.equal(await scopedB.get("vega_quickDownload"), true);
  assert.deepEqual(await scopedA.keys(), ["youtube_visitor_data"]);
  assert.equal((await store.healthCheck()).status, "ok");

  await scopedA.clear();
  assert.equal(await scopedA.get("youtube_visitor_data"), undefined);
  assert.equal(await scopedB.get("vega_quickDownload"), true);

  // Outage resilience: network/HTTP failures must not crash callers
  const brokenStore = new UpstashKVStore({
    restUrl: "https://example.upstash.io",
    restToken: "test-token-secret",
    fetchFn: async () => {
      throw new Error("Connection reset by peer");
    },
  });
  assert.equal(await brokenStore.scope("youtube").get("k"), undefined);
  await brokenStore.scope("youtube").set("k", "val");
  assert.equal(await brokenStore.scope("youtube").delete("k"), false);
  assert.deepEqual(await brokenStore.scope("youtube").keys(), []);
  assert.equal((await brokenStore.healthCheck()).status, "degraded");
});

test("createKVStore falls back to memory cleanly and validates Upstash credentials when enabled", () => {
  const cfgEmptyEnv = loadConfig({
    NODE_ENV: "",
    PORT: "",
    KV_BACKEND: " ",
    REQUEST_TIMEOUT_MS: "",
    PROVIDER_CONCURRENCY_LIMIT: "",
    RATE_LIMIT_WINDOW_MS: "",
    RATE_LIMIT_MAX_REQUESTS: "",
    CACHE_ENABLED: "",
    CACHE_DEFAULT_TTL_SECONDS: "",
    LOG_LEVEL: " ",
  });
  assert.equal(cfgEmptyEnv.nodeEnv, "production");
  assert.equal(cfgEmptyEnv.port, 3000);
  assert.equal(cfgEmptyEnv.kvBackend, "memory");
  assert.equal(cfgEmptyEnv.cacheEnabled, true);
  assert.equal(loadConfig({ NODE_ENV: "staging" }).nodeEnv, "production");
  assert.equal(loadConfig({ NODE_ENV: "dev" }).nodeEnv, "development");

  const cfgDefault = loadConfig({});
  const mem = createKVStore(cfgDefault);
  assert.equal(mem.backend, "memory");
  assert.equal(mem.persistent, false);

  assert.throws(
    () => loadConfig({ KV_BACKEND: "upstash" }),
    /UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN/,
  );

  const cfgUpstash = loadConfig({
    KV_BACKEND: "upstash",
    UPSTASH_REDIS_REST_URL: "https://redis.upstash.io",
    UPSTASH_REDIS_REST_TOKEN: "secret-tok",
  });
  const upstash = createKVStore(cfgUpstash, {
    fetchFn: async () => ({ ok: true, status: 200, json: async () => ({ result: "PONG" }), text: async () => "" }),
  });
  assert.equal(upstash.backend, "upstash");
  assert.equal(upstash.persistent, true);
});

test("Secret redaction masks tokens, cookies, auth headers, and GitHub PATs", () => {
  const redactedObj = redactSecrets({
    authorization: "Bearer super-secret-jwt",
    cookie: "cf_clearance=abc123; t_hash_t=xyz789",
    nested: {
      apiKey: "my-api-key",
      token: "tok_123",
      safeField: "visible",
    },
  });
  assert.equal(redactedObj.authorization, "[REDACTED]");
  assert.equal(redactedObj.cookie, "[REDACTED]");
  assert.equal(redactedObj.nested.apiKey, "[REDACTED]");
  assert.equal(redactedObj.nested.token, "[REDACTED]");
  assert.equal(redactedObj.nested.safeField, "visible");

  const fakePat = ["ghp", "_1234567890abcdef123456"].join("");
  const str = redactStringSecrets(
    `Authorization: Bearer mytoken cf_clearance=secret123 ${fakePat} https://host/play?token=abc`,
  );
  assert.ok(!str.includes("mytoken"));
  assert.ok(!str.includes("secret123"));
  assert.ok(!str.includes(fakePat));
  assert.ok(!str.includes("token=abc"));

  const streams = normalizeStreams(
    [
      {
        server: "CDN",
        link: "https://cdn.example.com/video.m3u8",
        type: "m3u8",
        headers: {
          Referer: "https://cdn.example.com/",
          Cookie: "cf_clearance=secret",
          Authorization: "Bearer secret",
        },
        drm: {
          type: "widevine",
          licenseServer: "https://license.example.com",
          headers: {
            Authorization: "Bearer lic-secret",
            "X-Custom": "safe",
          },
        },
      },
    ],
    { isDownload: false },
  );
  assert.equal(streams[0].headers.Referer, "https://cdn.example.com/");
  assert.equal(streams[0].headers.Cookie, undefined);
  assert.equal(streams[0].headers.Authorization, undefined);
  assert.equal(streams[0].drm.headers.Authorization, undefined);
  assert.equal(streams[0].drm.headers["X-Custom"], "safe");

  const downloadStreams = normalizeStreams(
    [
      { server: "DRM", link: "https://cdn.example.com/a.mpd", type: "mpd", drm: { type: "clearkey", clearKeys: { a: "b" } } },
      { server: "MP4", link: "https://cdn.example.com/a.mp4", type: "mp4" },
    ],
    { isDownload: true },
  );
  assert.equal(downloadStreams.length, 1);
  assert.equal(downloadStreams[0].server, "MP4");
});

test("SSRF guard blocks loopback, private IPs, metadata endpoints, DNS rebinding, and unsafe redirects", async () => {
  for (const ip of [
    "127.0.0.1",
    "10.0.0.1",
    "172.16.0.5",
    "192.168.1.10",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "fc00::1",
    "fe80::1",
  ]) {
    assert.equal(isPrivateOrReservedIp(ip), true, `Expected ${ip} to be blocked`);
  }
  assert.equal(isPrivateOrReservedIp("93.184.216.34"), false);

  for (const badUrl of [
    "http://localhost:3000/secret",
    "http://127.0.0.1/admin",
    "http://169.254.169.254/latest/meta-data/",
    "http://metadata.google.internal/computeMetadata/v1/",
    "http://[::1]:8080/",
    "file:///etc/passwd",
    "ftp://example.com/file",
    "http://user:pass@example.com/",
  ]) {
    assert.throws(() => assertSafePublicUrl(badUrl), /blocked|Unsupported URL|Invalid/);
    assert.throws(() => validateProviderInputLink(badUrl), /blocked|Unsupported URL|Invalid/);
  }
  assert.throws(() => validateProviderInputLink("//127.0.0.1/test"), /blocked/);

  // Relative paths, IDs, and provider-internal schemes remain valid
  assert.equal(validateProviderInputLink("/movie/12345"), "/movie/12345");
  assert.equal(validateProviderInputLink("tt1375666"), "tt1375666");
  assert.equal(validateProviderInputLink("livetgtv://channel/1"), "livetgtv://channel/1");
  assert.equal(validateProviderInputLink("castle://media/123"), "castle://media/123");
  assert.equal(validateProviderInputLink("series::toonix:123"), "series::toonix:123");
  assert.throws(
    () => validateProviderInputLink("watchanimeworld://season?url=http%3A%2F%2F127.0.0.1%2F"),
    /blocked/,
  );

  // DNS resolution pointing to private IP is blocked
  await assert.rejects(
    validateOutgoingUrl("https://evil-rebind.example.com/data", {
      checkDns: true,
      dnsLookup: async () => [{ address: "127.0.0.1", family: 4 }],
    }),
    /blocked private or reserved IP/,
  );

  // Redirect revalidation in safe Axios blocks redirects to private hosts
  const safeAxios = createSafeAxios({
    timeoutMs: 3000,
    urlsJsonPath: "urls.json",
    checkDns: true,
    dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    axiosTransport: async () => ({
      status: 302,
      statusText: "Found",
      headers: { location: "http://169.254.169.254/latest/meta-data/" },
      data: "",
      config: {},
      request: {},
    }),
  });
  await assert.rejects(
    safeAxios.get("https://public.example.com/start"),
    /blocked/,
  );

  // Real local HTTP server redirect test with createSafeFetch
  const server = http.createServer((_req, res) => {
    res.writeHead(302, { Location: "http://127.0.0.1:1/" });
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const safeFetch = createSafeFetch({
      timeoutMs: 2000,
      urlsJsonPath: "urls.json",
      checkDns: false,
    });
    await assert.rejects(
      safeFetch(`http://127.0.0.1:${server.address().port}/`),
      /blocked/,
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
