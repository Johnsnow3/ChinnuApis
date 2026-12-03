# ChinnuApis

> **Powering Your Cinema. Your Universe.**  
> A unified content-provider REST API platform powered by TypeScript provider modules from [Zenda-Cross/vega-providers](https://github.com/Zenda-Cross/vega-providers).

---

## Overview

**ChinnuApis** wraps the Vega provider architecture into an independent, production-hardened Node.js + TypeScript REST API service ready for Railway deployment, while keeping provider modules cleanly separated and automatically synchronized with upstream updates.

### Key Features
- **Versioned REST API (`/api/v1`)** exposing provider discovery, status, catalogs, genres, posts, search, metadata, dynamic episodes, and stream resolution.
- **Interactive Developer Docs** via Swagger UI (`/docs`) and OpenAPI 3.0.3 (`/openapi.json`).
- **Pluggable KV Storage (`kvStore`)** supporting zero-setup `MemoryKVStore` (default) and persistent `UpstashKVStore` (Upstash Redis Free REST API) with strict per-provider namespace isolation.
- **Security & Hardening**: Zod input validation, explicit CORS allowlist, per-IP rate limiting, optional API key auth (`X-API-Key` / Bearer), secret redaction in logs/responses, bounded concurrency semaphore, upstream timeouts, and SSRF + DNS + redirect protection.
- **Automatic Upstream Synchronization**: Scheduled & manual GitHub Actions workflow (`.github/workflows/sync-upstream.yml`) that performs real Git merges from `Zenda-Cross/vega-providers`, runs builds & tests, protects ChinnuApis-owned files, and opens verified PRs.

---

## Quick Start

```bash
# 1. Install locked dependencies
npm ci

# 2. Build upstream providers (dist/) and ChinnuApis server (dist-server/)
npm run build:all

# 3. Copy environment template and configure as needed
cp .env.example .env

# 4. Run ChinnuApis production server
npm run start:prod
```

Visit:
- Root Info: `http://localhost:3000/`
- Health Check: `http://localhost:3000/health`
- Swagger UI Docs: `http://localhost:3000/docs`
- OpenAPI Spec: `http://localhost:3000/openapi.json`
- Provider List: `http://localhost:3000/api/v1/providers`

---

## Scripts

| Script | Purpose |
|---|---|
| `npm run build` | Build original upstream providers into `dist/` |
| `npm run build:server` | Compile ChinnuApis REST API into `dist-server/` |
| `npm run build:all` | Run both provider and server builds |
| `npm run start:prod` | Start ChinnuApis production server (`node dist-server/server.js`) |
| `npm run test:unit` | Build providers and run upstream unit tests |
| `npm run test:api` | Build server and run ChinnuApis API, KV, security & sync tests |
| `npm run test:all` | Run both upstream unit tests and ChinnuApis API tests |
| `npm test` | Run original live provider integration tester |

---

## Documentation

- [API Documentation](docs/API_DOCUMENTATION.md)
- [Provider Capabilities & Limitations](docs/PROVIDER_CAPABILITIES.md)
- [Railway Deployment Guide](docs/RAILWAY_DEPLOYMENT.md)
- [Upstream Synchronization & File Ownership](docs/UPSTREAM_SYNC.md)
- [DRM Streams Reference (Upstream)](docs/provider-drm.md)
- [Hold to Preview Reference (Upstream)](docs/hold-to-preview.md)

---

## Attribution & Legal Notices

- **Original Provider Repository:** [Zenda-Cross/vega-providers](https://github.com/Zenda-Cross/vega-providers) (ISC License).  
- ChinnuApis preserves all original provider implementations, attribution, and notices without claiming authorship of upstream provider modules.

### DMCA Notice
We issue this notice to clarify that this repository operates like standard web browsers by retrieving publicly linked metadata and video URLs from the Internet and does not, by itself, host, control, or store media files. Any content accessed through upstream provider modules is provided by third-party websites or file hosts and is not hosted, controlled, or maintained on this repository. Pursuant to the DMCA (17 U.S.C. §§ 1201–1205, 17 U.S.C. § 512), copyright owners seeking removal of infringing material should direct notice-and-takedown requests to the third-party hosting websites or file hosts.
