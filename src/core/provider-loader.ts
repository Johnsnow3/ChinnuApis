import fs from "fs";
import path from "path";

export type ProviderModuleName =
  | "catalog"
  | "posts"
  | "meta"
  | "stream"
  | "episodes"
  | "settings";

export interface ManifestEntry {
  display_name: string;
  value: string;
  version: string;
  icon?: string;
  type?: string;
  disabled?: boolean;
  adult?: boolean;
  hasSettings?: boolean;
  moduleVersionHeader?: boolean;
}

export type WebViewRequirement = "none" | "on_challenge" | "always";

export interface ProviderCapabilities {
  catalog: boolean;
  genres: boolean;
  posts: boolean;
  search: boolean;
  meta: boolean;
  episodes: boolean;
  stream: boolean;
  settings: boolean;
  settingsAction: boolean;
  dynamicCatalog: boolean;
  requiresWebView: WebViewRequirement;
  supportsDrmMetadata: boolean;
}

export interface LoadedProvider {
  id: string;
  name: string;
  version: string;
  category: string;
  enabled: boolean;
  adult: boolean;
  icon: string | null;
  hasSettings: boolean;
  modules: ProviderModuleName[];
  capabilities: ProviderCapabilities;
  limitations: string[];
  loadedModules: Partial<Record<ProviderModuleName, Record<string, any>>>;
}

const MODULE_NAMES: ProviderModuleName[] = [
  "catalog",
  "posts",
  "meta",
  "stream",
  "episodes",
  "settings",
];

function inspectSourceCapabilities(
  sourceDir: string,
  providerId: string,
  entry: ManifestEntry,
): {
  requiresWebView: WebViewRequirement;
  supportsDrmMetadata: boolean;
  limitations: string[];
} {
  const limitations: string[] = [];
  if (entry.disabled) {
    limitations.push("Disabled in upstream manifest.json");
  }

  let usesWebView = false;
  let usesDrm = false;
  let usesAes = false;

  if (fs.existsSync(sourceDir)) {
    const tsFiles = fs.readdirSync(sourceDir).filter((f) => f.endsWith(".ts"));
    for (const file of tsFiles) {
      const content = fs.readFileSync(path.join(sourceDir, file), "utf8");
      if (/\bopenWebView\b/.test(content)) usesWebView = true;
      if (/clearKeys|licenseServer|\bdrm\s*:/.test(content)) usesDrm = true;
      if (/\bAes\b/.test(content)) usesAes = true;
    }
  }

  let requiresWebView: WebViewRequirement = "none";
  if (providerId === "kartoons" || providerId === "cncverse") {
    requiresWebView = "always";
    limitations.push(
      providerId === "kartoons"
        ? "Requires Vega interactive WebView (openWebView) device linking unless a valid session exists in KV store"
        : "Requires Vega interactive WebView setup or a preconfigured CNCVerse bridge manifest URL in KV store",
    );
  } else if (usesWebView) {
    requiresWebView = "on_challenge";
    limitations.push(
      "Uses Vega interactive WebView (openWebView) as fallback when challenged by Cloudflare/WAF; returns UNSUPPORTED_CAPABILITY on HTTP 403 challenge",
    );
  }

  if (usesDrm) {
    limitations.push(
      "Returns inline ClearKey DRM metadata for playback; excluded from downloads and requires a ClearKey-capable player",
    );
  }

  if (usesAes) {
    limitations.push(
      "Relies on Vega app-injected Aes.sha1 helper for search hashing",
    );
  }

  if (providerId === "moviesApi") {
    limitations.push("Only exports getStream; catalog/posts/meta are not implemented");
  }

  return {
    requiresWebView,
    supportsDrmMetadata: usesDrm,
    limitations,
  };
}

export function loadProvidersFromDisk(rootDir: string): LoadedProvider[] {
  const manifestPath = path.join(rootDir, "manifest.json");
  const distDir = path.join(rootDir, "dist");
  const providersDir = path.join(rootDir, "providers");

  if (!fs.existsSync(manifestPath)) {
    throw new Error(`manifest.json not found at ${manifestPath}`);
  }

  const manifest = JSON.parse(
    fs.readFileSync(manifestPath, "utf8"),
  ) as ManifestEntry[];

  const loaded: LoadedProvider[] = [];

  for (const entry of manifest) {
    const providerId = entry.value;
    const providerDistDir = path.join(distDir, providerId);
    const providerSrcDir = path.join(providersDir, providerId);

    const modules: ProviderModuleName[] = [];
    const loadedModules: Partial<Record<ProviderModuleName, Record<string, any>>> = {};

    if (fs.existsSync(providerDistDir)) {
      for (const moduleName of MODULE_NAMES) {
        const compiledFile = path.join(providerDistDir, `${moduleName}.js`);
        if (!fs.existsSync(compiledFile)) continue;
        try {
          const resolved = require.resolve(compiledFile);
          delete require.cache[resolved];
          const mod = require(resolved);
          loadedModules[moduleName] = mod;
          modules.push(moduleName);
        } catch {
          // Leave unloaded if corrupt/broken so one provider never crashes startup
        }
      }
    }

    const catalogMod = loadedModules.catalog;
    const postsMod = loadedModules.posts;
    const metaMod = loadedModules.meta;
    const streamMod = loadedModules.stream;
    const episodesMod = loadedModules.episodes;
    const settingsMod = loadedModules.settings;

    const sourceInfo = inspectSourceCapabilities(providerSrcDir, providerId, entry);

    const capabilities: ProviderCapabilities = {
      catalog: Boolean(catalogMod && catalogMod.catalog !== undefined),
      genres: Boolean(catalogMod && catalogMod.genres !== undefined),
      posts: typeof postsMod?.getPosts === "function",
      search: typeof postsMod?.getSearchPosts === "function",
      meta: typeof metaMod?.getMeta === "function",
      episodes: typeof episodesMod?.getEpisodes === "function",
      stream: typeof streamMod?.getStream === "function",
      settings: typeof settingsMod?.getSettingsSchema === "function",
      settingsAction: typeof settingsMod?.onSettingsAction === "function",
      dynamicCatalog: typeof catalogMod?.catalog === "function",
      requiresWebView: sourceInfo.requiresWebView,
      supportsDrmMetadata: sourceInfo.supportsDrmMetadata,
    };

    loaded.push({
      id: providerId,
      name: entry.display_name,
      version: entry.version,
      category: entry.type || "global",
      enabled: !entry.disabled,
      adult: Boolean(entry.adult),
      icon: entry.icon || null,
      hasSettings: Boolean(entry.hasSettings || capabilities.settings),
      modules,
      capabilities,
      limitations: sourceInfo.limitations,
      loadedModules,
    });
  }

  return loaded;
}
