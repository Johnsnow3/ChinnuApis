const SENSITIVE_STREAM_HEADERS = new Set([
  "cookie",
  "set-cookie",
  "authorization",
  "proxy-authorization",
  "x-api-key",
  "x-auth-token",
  "x-session-token",
]);

function sanitizePlaybackHeaders(
  headers: unknown,
): Record<string, string> | undefined {
  if (!headers || typeof headers !== "object" || Array.isArray(headers)) {
    return undefined;
  }
  const safe: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
    if (!key || SENSITIVE_STREAM_HEADERS.has(key.toLowerCase())) {
      continue;
    }
    if (value !== undefined && value !== null) {
      safe[key] = String(value);
    }
  }
  return Object.keys(safe).length > 0 ? safe : undefined;
}

function sanitizeDrmMetadata(drm: unknown): Record<string, unknown> | undefined {
  if (!drm || typeof drm !== "object" || Array.isArray(drm)) {
    return undefined;
  }
  const raw = drm as Record<string, unknown>;
  const normalized: Record<string, unknown> = {
    type: raw.type,
  };

  if (typeof raw.licenseServer === "string" && raw.licenseServer.trim()) {
    normalized.licenseServer = raw.licenseServer.trim();
  }
  if (raw.clearKeys && typeof raw.clearKeys === "object" && !Array.isArray(raw.clearKeys)) {
    normalized.clearKeys = raw.clearKeys;
  }
  const safeDrmHeaders = sanitizePlaybackHeaders(raw.headers);
  if (safeDrmHeaders) {
    normalized.headers = safeDrmHeaders;
  }
  if (typeof raw.multiDrm === "boolean") normalized.multiDrm = raw.multiDrm;
  if (typeof raw.contentId === "string") normalized.contentId = raw.contentId;
  if (typeof raw.certificateUrl === "string") normalized.certificateUrl = raw.certificateUrl;
  if (typeof raw.base64Certificate === "boolean") {
    normalized.base64Certificate = raw.base64Certificate;
  }

  return normalized;
}

export function normalizeStreams(
  rawStreams: unknown,
  options: { isDownload?: boolean } = {},
) {
  if (!Array.isArray(rawStreams)) return [];

  const result: Array<Record<string, unknown>> = [];

  for (const item of rawStreams) {
    if (!item || typeof item !== "object") continue;
    const stream = item as Record<string, unknown>;
    if (!stream.link || typeof stream.link !== "string") continue;

    // DRM playback streams are excluded from downloads.
    if (options.isDownload && stream.drm) {
      continue;
    }

    const normalized: Record<string, unknown> = {
      server: String(stream.server || "Default"),
      link: stream.link,
      type: String(stream.type || "unknown"),
    };

    if (stream.quality !== undefined) normalized.quality = String(stream.quality);
    if (typeof stream.tag === "string") normalized.tag = stream.tag;
    if (Array.isArray(stream.tags)) normalized.tags = stream.tags;
    if (Array.isArray(stream.subtitles)) normalized.subtitles = stream.subtitles;
    if (Array.isArray(stream.skip)) normalized.skip = stream.skip;

    const safeHeaders = sanitizePlaybackHeaders(stream.headers);
    if (safeHeaders) {
      normalized.headers = safeHeaders;
    }

    if (stream.drm && !options.isDownload) {
      const safeDrm = sanitizeDrmMetadata(stream.drm);
      if (safeDrm) {
        normalized.drm = safeDrm;
      }
    }

    result.push(normalized);
  }

  return result;
}

export function normalizePosts(rawPosts: unknown) {
  if (!Array.isArray(rawPosts)) return [];
  return rawPosts.filter((p) => p && typeof p === "object");
}

export function normalizeCatalog(rawCatalog: unknown) {
  if (!Array.isArray(rawCatalog)) return [];
  return rawCatalog.filter((c) => c && typeof c === "object");
}

export function normalizeEpisodes(rawEpisodes: unknown) {
  if (!Array.isArray(rawEpisodes)) return [];
  return rawEpisodes.filter((e) => e && typeof e === "object");
}

export function normalizeMeta(rawMeta: unknown) {
  if (!rawMeta || typeof rawMeta !== "object" || Array.isArray(rawMeta)) {
    return null;
  }
  return rawMeta as Record<string, unknown>;
}
