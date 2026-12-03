# ChinnuApis Railway Deployment Guide

Deploy **ChinnuApis** (*Powering Your Cinema. Your Universe.*) independently on Railway Free / Trial infrastructure using low memory, graceful shutdown, and optional Upstash Redis Free persistence.

---

## Step-by-Step Railway Deployment

### 1. Push ChinnuApis to Your GitHub Repository
Ensure your local repository is committed and pushed to your own `origin` repository (`https://github.com/Johnsnow3/ChinnuApis.git`):

```bash
git remote -v
git push -u origin main
```

### 2. Create a Railway Project
1. Sign in to [Railway](https://railway.app/).
2. Click **New Project** in the Railway dashboard.

### 3. Connect Your GitHub Repository
1. Choose **Deploy from GitHub repo**.
2. Select `Johnsnow3/ChinnuApis` (authorize GitHub access if prompted) and choose branch `main`.

### 4. Configure Build and Start Commands
`railway.json` is included in the repository and preconfigures:
- **Build Command:** `npm run build:all` (Railway automatically installs dependencies with `npm ci` first; required build packages such as `esbuild`, `terser`, `typescript`, and `@types/*` live in `dependencies` so `npm run build:all` succeeds even when `NODE_ENV=production` omits `devDependencies`)
- **Start Command:** `npm run start:prod` (`node dist-server/server.js`, with zero dev watchers or nodemon)
- **Healthcheck Path:** `/health`

If configuring manually in Railway Service Settings, set those exact commands and ensure Node.js 20+ is used. If you want optional `devDependencies` (such as `playwright-core` or `nodemon`) installed on Railway as well, you may optionally set `NPM_CONFIG_INCLUDE=dev`, though it is not required for production builds or startup.

### 5. Add Environment Variables
In your Railway service **Variables** tab, configure:

```env
NODE_ENV=production
KV_BACKEND=memory
API_AUTH_ENABLED=false
API_KEY=
CORS_ORIGINS=
REQUEST_TIMEOUT_MS=30000
PROVIDER_CONCURRENCY_LIMIT=10
RATE_LIMIT_WINDOW_MS=60000
RATE_LIMIT_MAX_REQUESTS=60
CACHE_ENABLED=true
CACHE_DEFAULT_TTL_SECONDS=300
LOG_LEVEL=info
```

> Do **not** hardcode `PORT` unless required; Railway automatically injects `PORT`, and ChinnuApis binds to `0.0.0.0:$PORT`.  
> If exposing publicly for production integration, set `API_AUTH_ENABLED=true`, generate a strong random `API_KEY`, and restrict `CORS_ORIGINS` to your allowed frontend domains.

### 6. Add Upstash Credentials (Only If Using Persistent KV)
By default, `KV_BACKEND=memory` works with zero external database and logs a warning that KV state resets on restart.

If you want small provider settings/session metadata to persist across Railway restarts:
1. Create a free database at [Upstash Console](https://console.upstash.com/) (choose a region close to your Railway region).
2. Copy the **REST URL** and **REST Token**.
3. Set in Railway Variables:
   ```env
   KV_BACKEND=upstash
   UPSTASH_REDIS_REST_URL=https://<your-endpoint>.upstash.io
   UPSTASH_REDIS_REST_TOKEN=<your-token>
   ```
Do **not** deploy an extra Railway Postgres/Redis database service unless genuinely required.

### 7. Generate a Railway Public Domain
1. Open your Railway service **Settings -> Networking -> Public Networking**.
2. Click **Generate Domain** (e.g., `chinnuapis-production.up.railway.app`).

### 8. Inspect Build and Deploy Logs
In Railway **Deployments -> View Logs**, confirm:
- Railway's install phase installs locked dependencies cleanly, and `npm run build:all` builds all 73 providers into `dist/` and compiles `dist-server/`.
- Startup log prints JSON `"message":"ChinnuApis started"` listening on `0.0.0.0:<PORT>`.
- If `KV_BACKEND=memory`, confirm the non-persistent memory warning appears cleanly without errors.

### 9. Test `/health`
```bash
curl -sS https://<your-railway-domain>/health
```
Confirm `"status": "ok"`, `"service": "ChinnuApis"`, `"providers.total": 73`, and expected `kvStore.backend`.

### 10. Test `/api/v1/providers`
```bash
curl -sS https://<your-railway-domain>/api/v1/providers
```
(Add `-H "X-API-Key: <your-key>"` if `API_AUTH_ENABLED=true`.)

### 11. Test Representative Provider Operations
Test providers that work over standard server HTTP requests (without Vega's interactive `openWebView`):

```bash
# Internet Archive catalog -> posts -> meta -> stream
curl -sS "https://<your-railway-domain>/api/v1/providers/internetArchive/catalog"
curl -sS "https://<your-railway-domain>/api/v1/providers/internetArchive/search?q=night+of+the+living+dead&page=1"

# YouTube catalog / search
curl -sS "https://<your-railway-domain>/api/v1/providers/youtube/search?q=blender+open+movie&page=1"

# OpenAPI / Swagger UI
curl -I "https://<your-railway-domain>/docs/"
```

### 12. Railway Free / Trial Limits, Cold Starts & Upstash Quotas
Verify current pricing and quotas on Railway and Upstash before relying on them in production, as free-tier rules can change:
- **Railway Free / Trial:** Has monthly usage credit caps, memory/CPU limits, and idle sleep behavior (app sleeping). Once monthly free credit is exhausted, the service stops until the next billing cycle or plan upgrade.
- **Cold Starts:** Because Railway may sleep idle containers, the first incoming request after sleep incurs startup latency (~1–3s for Node + manifest/bundle loading). Keep `CACHE_ENABLED=true` and `PROVIDER_CONCURRENCY_LIMIT=10` to stay well inside Railway's memory footprint.
- **Upstash Redis Free:** Has monthly command, storage, and bandwidth caps. ChinnuApis only uses Upstash for small provider settings/session state (not ordinary catalog/search caching or media storage, and caps KV values at 512 KB). Ordinary response caching uses ChinnuApis's bounded in-memory TTL cache.
- **Headless Limitations:** Providers/extractors requiring Vega Mobile's interactive `openWebView` Cloudflare solver cannot solve interactive challenges on Railway and cleanly return `501 UNSUPPORTED_CAPABILITY` when challenged.
