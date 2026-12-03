# ChinnuApis Provider Capabilities & Tested Matrix

> **Honesty Guarantee:** Compilation alone does not imply runtime support. Every status below reflects actual live probes executed through the ChinnuApis REST API on `2026-12-03T03:41:05.520Z` against `Zenda-Cross/vega-providers` commit `31f8ec9a81ce0e7ece603877335ef251612527dc`.

## Summary

- **Total Providers in `manifest.json`:** 73 (all 73 build into `dist/` and load into the ChinnuApis registry)
- **Enabled in Upstream `manifest.json`:** 45
- **Disabled in Upstream `manifest.json`:** 28 (exposed as `enabled: false`, return `403 PROVIDER_DISABLED`)
- **Full Chain Verified (`catalog -> posts -> meta -> [episodes] -> stream`):** 16 enabled providers
- **Partial / Upstream-Dependent (`catalog` / `posts` / `meta` worked; `stream` or deeper stage hit timeout, WAF, or empty item):** 28 enabled providers
- **Catalog Blocked by App-Only Interactive Requirement:** 1 enabled provider (`kartoons` requires Vega `openWebView` device linking unless a pre-linked token is in `kvStore`)
- **Media Playback Note:** Stream resolution validates JSON structure and provider-supplied URLs/metadata; actual video playback inside a client media player (e.g., ClearKey DASH or signed CDN streams) is not verified by this server-side probe.

## Known Headless / Server Runtime Limitations

1. **`openWebView` (Interactive WAF / Login Dialogs):** Headless Node/Railway environments do not provide Vega Mobile's interactive WebView solver. Providers that fall back to `openWebView` (`1cinevood`, `katmovies`, `mod`, `uhd`, `movies4u`, `zeefliz`, `missav`, `kartoons`, `cncverse`, and extractors `zcloud`/`hubcloud`/`gdflix`) run normally over HTTP when unchallenged, and return `501 UNSUPPORTED_CAPABILITY` if challenged or unlinked.
2. **`curl-cffi-node` Native Binary:** `providers/providerContext.ts` imports `curl-cffi-node`, whose native binding fails to load on Linux x86_64 Node 24 (`ERR: Failed to load native binding`). ChinnuApis isolates provider execution onto a safe Axios + Fetch context with SSRF, DNS, and redirect validation instead of relying on `curl-cffi-node`.
3. **DRM Playback Metadata:** `durbinLive` and `liveTgTv` can return ClearKey DRM metadata (`drm: { type: "clearkey", clearKeys }`) during playback (`download=false`). ChinnuApis omits DRM streams when `download=true`, and playback requires a ClearKey-capable player.
4. **`cncverse` Bridge:** Requires a user-supplied bridge manifest URL (`cncverse_bridgeUrl` in `kvStore`) or Vega WebView setup.
5. **Upstream Timeouts:** Some multi-mirror or slow target hosts (e.g., `netflixMirror`, `primeMirror`, `disneyMirror`, `showbox`, `movies4u`, `hdhub4u`, `vega`, `mod`, `4khdhub`) exceeded the 12s probe timeout on live calls; increasing `REQUEST_TIMEOUT_MS` (up to `30000` default) may allow slower extractors to finish.

## Enabled Providers (45 Tested Live)

| ID | Name | Cat | Catalog | Posts | Search | Meta | Episodes | Stream |
|---|---|---|---|---|---|---|---|---|
| `vega` | VMovies | global | ok (4) | ok (21) | ok (12) | ok (type=series, linkList=3) | ok (2) | err 504 (PROVIDER_TIMEOUT: Provider 'vega' timed out during getStream after 12000ms) |
| `autoEmbed` | MultiStream | global | ok (4) | ok (50) | ok (40) | ok (type=movie, linkList=1) | n/a (directLinks) | err 504 (PROVIDER_TIMEOUT: Provider 'autoEmbed' timed out during getStream after 12000ms) |
| `cncverse` | CNCVerse | global | ok (1) | err 502 (UPSTREAM_ERROR: Provider 'cncverse' failed during getPosts: CNCVerse: set your bridge manifest U) | — | — | — | — |
| `drive` | MoviesDrive | global | ok (4) | ok (24) | ok (6) | ok (type=series, linkList=8) | ok (1) | err 200 (empty: empty) |
| `4khdhub` | 4khdHub | global | ok (4) | ok (18) | ok (5) | ok (type=series, linkList=5) | n/a (directLinks) | err 504 (PROVIDER_TIMEOUT: Provider '4khdhub' timed out during getStream after 12000ms) |
| `1cinevood` | Cinewood | global | ok (2) | ok (26) | ok (26) | err 501 (UNSUPPORTED_CAPABILITY) | — | — |
| `katmovies` | KatMoviesHd | global | ok (3) | err 504 (PROVIDER_TIMEOUT: Provider 'katmovies' timed out during getPosts after 12000ms) | — | — | — | — |
| `mod` | MoviesMod | global | ok (4) | ok (22) | ok (15) | ok (type=series, linkList=4) | ok (7) | err 504 (PROVIDER_TIMEOUT: Provider 'mod' timed out during getStream after 12000ms) |
| `uhd` | UHDMovies | global | ok (4) | ok (12) | ok (4) | ok (type=movie, linkList=3) | n/a (directLinks) | ok (2) |
| `movieBoxWeb` | MovieBox Web | global | ok (3) | ok (18) | ok (10) | ok (type=series, linkList=10) | ok (35) | ok (3) |
| `gokuHD` | GokuHD | global | ok (5) | ok (10) | ok (0) | ok (type=series, linkList=6) | ok (6) | ok (1) |
| `dramacool` | DramaCool | global | ok (2) | ok (35) | ok (5) | ok (type=series, linkList=1) | n/a (directLinks) | ok (1) |
| `eonMovies` | EonMovies | global | ok (6) | ok (36) | ok (5) | ok (type=series, linkList=1) | n/a (directLinks) | err 504 (PROVIDER_TIMEOUT: Provider 'eonMovies' timed out during getStream after 12000ms) |
| `movies4u` | Movies4U | global | ok (2) | err 504 (PROVIDER_TIMEOUT: Provider 'movies4u' timed out during getPosts after 12000ms) | — | — | — | — |
| `zeefliz` | Zeefliz | global | ok (2) | ok (32) | err 501 (UNSUPPORTED_CAPABILITY) | ok (type=series, linkList=3) | n/a (directLinks) | err 504 (PROVIDER_TIMEOUT: Provider 'zeefliz' timed out during getStream after 12000ms) |
| `netflixMirror` | NetflixMirror | global | ok (4) | err 504 (PROVIDER_TIMEOUT: Provider 'netflixMirror' timed out during getPosts after 12000ms) | — | — | — | — |
| `primeMirror` | PrimeMirror | global | ok (4) | err 504 (PROVIDER_TIMEOUT: Provider 'primeMirror' timed out during getPosts after 12000ms) | — | — | — | — |
| `disneyMirror` | DisneyMirror | global | ok (4) | err 504 (PROVIDER_TIMEOUT: Provider 'disneyMirror' timed out during getPosts after 12000ms) | — | — | — | — |
| `hdhub4u` | HdHub4u | global | ok (4) | ok (65) | ok (14) | ok (type=series, linkList=2) | n/a (directLinks) | err 504 (PROVIDER_TIMEOUT: Provider 'hdhub4u' timed out during getStream after 12000ms) |
| `moviezwap` | MoviezWap | india | ok (4) | ok (21) | ok (7) | ok (type=movie, linkList=6) | ok (2) | ok (1) |
| `showbox` | ShowBox | english | ok (3) | err 504 (PROVIDER_TIMEOUT: Provider 'showbox' timed out during getPosts after 12000ms) | — | — | — | — |
| `kissKh` | KissKh | english | ok (4) | err 200 (empty: empty) | — | — | — | — |
| `luxMovies` | RogMovies | india | ok (4) | ok (22) | ok (0) | ok (type=series, linkList=5) | ok (8) | ok (3) |
| `topmovies` | TopMovies | india | ok (4) | ok (20) | ok (0) | ok (type=movie, linkList=3) | n/a (directLinks) | err 504 (PROVIDER_TIMEOUT: Provider 'topmovies' timed out during getStream after 12000ms) |
| `torrentio` | Torrentio | global | ok (4) | ok (50) | ok (40) | ok (type=movie, linkList=1) | n/a (directLinks) | ok (51) |
| `anikoto` | Anikoto | anime | ok (7) | ok (30) | ok (26) | ok (type=series, linkList=1) | n/a (directLinks) | ok (12) |
| `kickAssAnime` | KickAssAnime | anime | ok (6) | ok (24) | ok (29) | ok (type=series, linkList=2) | n/a (directLinks) | err 504 (PROVIDER_TIMEOUT: Provider 'kickAssAnime' timed out during getStream after 12000ms) |
| `animesub` | AnimeSub+ | anime | ok (4) | ok (50) | ok (34) | ok (type=series, linkList=1) | n/a (directLinks) | ok (35) |
| `castle` | Castle TV | global | ok (3) | ok (20) | ok (13) | ok (type=movie, linkList=1) | n/a (directLinks) | ok (2) |
| `animesalt` | AnimeSalt | anime | ok (3) | ok (0) | ok (12) | — | — | — |
| `animeworld` | AnimeWorld | anime | ok (2) | ok (20) | ok (2) | ok (type=series, linkList=3) | ok (13) | ok (16) |
| `movielinkdb` | MovieLinkBD | india | ok (5) | err 504 (PROVIDER_TIMEOUT: Provider 'movielinkdb' timed out during getPosts after 12000ms) | — | — | — | — |
| `mxplayer` | MX Player | india | ok (5) | ok (20) | ok (10) | ok (type=movie, linkList=1) | n/a (directLinks) | ok (4) |
| `youtube` | YouTube | global | ok (7) | ok (3) | ok (16) | ok (type=movie, linkList=1) | n/a (directLinks) | ok (1) |
| `kartoons` | Kartoons | anime | err 501 (UNSUPPORTED_CAPABILITY: Provider 'kartoons' requires interactive Vega WebView verification or app-only l) | — | — | — | — | — |
| `internetArchive` | Internet Archive | global | ok (9) | ok (24) | ok (24) | ok (type=movie, linkList=1) | n/a (directLinks) | ok (30) |
| `rareanimes` | Rareanimes | india | ok (2) | ok (7) | ok (18) | ok (type=series, linkList=1) | n/a (directLinks) | err 200 (empty: empty) |
| `durbinLive` | DurbinLive | global | ok (5) | err 502 (UPSTREAM_ERROR: Provider 'durbinLive' failed during getPosts: DurbinLive posts failed: URL https) | — | — | — | — |
| `liveTgTv` | LiveTG TV | global | ok (25) | ok (40) | — | ok (type=movie, linkList=1) | n/a (directLinks) | ok (1, drm-metadata) |
| `aniDream` | AniDream | anime | ok (7) | err 502 (UPSTREAM_ERROR: Provider 'aniDream' failed during getPosts: AniDream posts failed: HTTP 403 Forb) | — | — | — | — |
| `extraflix` | ExtraFlix | global | ok (10) | err 504 (PROVIDER_TIMEOUT: Provider 'extraflix' timed out during getPosts after 12000ms) | — | — | — | — |
| `kartoons2` | Kartoons2 | anime | ok (6) | ok (100) | ok (4) | ok (type=series, linkList=23) | ok (71) | ok (1) |
| `missav` | MissAV | global | ok (7) | err 501 (UNSUPPORTED_CAPABILITY: Provider 'missav' requires interactive Vega WebView verification or app-only lin) | — | — | — | — |
| `xhamster` | xHamster | global | ok (5) | err 504 (PROVIDER_TIMEOUT: Provider 'xhamster' timed out during getPosts after 12000ms) | — | — | — | — |
| `pornhub` | Pornhub | global | ok (5) | err 504 (PROVIDER_TIMEOUT: Provider 'pornhub' timed out during getPosts after 12000ms) | — | — | — | — |

## Disabled Providers (28 in `manifest.json`)

| ID | Name | Version | Category | Reason / Status |
|---|---|---|---|---|
| `multi` | MultiMovies | 1.5 | global | Disabled in upstream `manifest.json` (`403 PROVIDER_DISABLED`) |
| `world4u` | World4uFree | 1.8 | global | Disabled in upstream `manifest.json` (`403 PROVIDER_DISABLED`) |
| `protonMovies` | ProtonMovies | 1.7 | global | Disabled in upstream `manifest.json` (`403 PROVIDER_DISABLED`) |
| `cinemaLuxe` | CinemaLuxe | 1.21 | global | Disabled in upstream `manifest.json` (`403 PROVIDER_DISABLED`) |
| `filmyfly` | FilmyFly | 1.10 | global | Disabled in upstream `manifest.json` (`403 PROVIDER_DISABLED`) |
| `movieBox` | MovieBox App | 2.5 | global | Disabled in upstream `manifest.json` (`403 PROVIDER_DISABLED`) |
| `mkvDrama` | MKVDrama | 1.74 | global | Disabled in upstream `manifest.json` (`403 PROVIDER_DISABLED`) |
| `kmMovies` | KmMovies | 2.35 | global | Disabled in upstream `manifest.json` (`403 PROVIDER_DISABLED`) |
| `katMovieFix` | KatMovieFix | 1.18 | global | Disabled in upstream `manifest.json` (`403 PROVIDER_DISABLED`) |
| `ringz` | Ringz | 1.2 | global | Disabled in upstream `manifest.json` (`403 PROVIDER_DISABLED`) |
| `ogomovies` | Ogomovies | 1.1 | india | Disabled in upstream `manifest.json` (`403 PROVIDER_DISABLED`) |
| `a111477` | A.111477 | 1.8 | english | Disabled in upstream `manifest.json` (`403 PROVIDER_DISABLED`) |
| `vadapav` | VadaPav | 1.1 | global | Disabled in upstream `manifest.json` (`403 PROVIDER_DISABLED`) |
| `moviesApi` | MoviesApi | 1.1 | english | Disabled in upstream `manifest.json` (`403 PROVIDER_DISABLED`) |
| `ridoMovies` | RidoMovies | 1.4 | english | Disabled in upstream `manifest.json` (`403 PROVIDER_DISABLED`) |
| `flixhq` | FlixHQ | 1.1 | english | Disabled in upstream `manifest.json` (`403 PROVIDER_DISABLED`) |
| `primewire` | Primewire | 1.4 | english | Disabled in upstream `manifest.json` (`403 PROVIDER_DISABLED`) |
| `hiAnime` | HiAnime | 1.2 | english | Disabled in upstream `manifest.json` (`403 PROVIDER_DISABLED`) |
| `animetsu` | Animetsu | 1.10 | english | Disabled in upstream `manifest.json` (`403 PROVIDER_DISABLED`) |
| `tokyoInsider` | TokyoInsider | 1.1 | english | Disabled in upstream `manifest.json` (`403 PROVIDER_DISABLED`) |
| `dooflix` | Dooflix | 1.5 | india | Disabled in upstream `manifest.json` (`403 PROVIDER_DISABLED`) |
| `guardahd` | GuardaHD | 2.0 | italy | Disabled in upstream `manifest.json` (`403 PROVIDER_DISABLED`) |
| `skyMovieHD` | SkyMovieHD | 1.18 | global | Disabled in upstream `manifest.json` (`403 PROVIDER_DISABLED`) |
| `Joya9tv` | Joya9tv | 1.20 | india | Disabled in upstream `manifest.json` (`403 PROVIDER_DISABLED`) |
| `uniquestream` | AnimeStream | 1.2 | english | Disabled in upstream `manifest.json` (`403 PROVIDER_DISABLED`) |
| `cinefreak` | CineFreak | 1.99 | global | Disabled in upstream `manifest.json` (`403 PROVIDER_DISABLED`) |
| `everything` | Everything | 1.6 | global | Disabled in upstream `manifest.json` (`403 PROVIDER_DISABLED`) |
| `1flex` | 1Flex | 1.0.6 | global | Disabled in upstream `manifest.json` (`403 PROVIDER_DISABLED`) |
