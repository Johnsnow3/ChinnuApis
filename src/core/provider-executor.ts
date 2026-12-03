import {
  AppError,
  ForbiddenHostError,
  ProviderConcurrencyError,
  ProviderTimeoutError,
  UnsupportedCapabilityError,
  UpstreamProviderError,
} from "./errors";
import { createRequestProviderContext, providerFetchStorage } from "./provider-context";
import { NetMirrorSessionCoordinator, isNetMirrorProvider } from "./netmirror-session";
import { LoadedProvider } from "./provider-loader";
import { ProviderRegistry } from "./provider-registry";
import {
  normalizeCatalog,
  normalizeEpisodes,
  normalizeMeta,
  normalizePosts,
  normalizeStreams,
} from "./response-normalizer";
import { Logger, redactStringSecrets } from "../services/logger";
import { DnsLookupFn } from "../services/ssrf-guard";
import { BoundedTTLCache, CACHE_TTLS } from "../services/ttl-cache";
import { ManagedKVStore } from "../storage/kv-store.interface";

class Semaphore {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly maxConcurrent: number) {}

  tryAcquire(): boolean {
    if (this.active < this.maxConcurrent) {
      this.active++;
      return true;
    }
    return false;
  }

  release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.queue.shift();
    if (next) next();
  }

  get inFlight(): number {
    return this.active;
  }
}

function isWebViewUnsupportedError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error || "");
  if (
    /webview support|openwebview|link your kartoons account|connect cncverse|cloudflare verification requires an app/i.test(
      msg,
    )
  ) {
    return true;
  }
  const resp = (error as any)?.response;
  const status = resp?.status;
  const body = typeof resp?.data === "string" ? resp.data : "";
  if (
    status === 403 &&
    (/<title>\s*(?:Just a moment|Attention Required)[^<]*<\/title>|cf-challenge-running|challenge-form/i.test(
      body,
    ) ||
      resp?.headers?.["cf-mitigated"] === "challenge")
  ) {
    return true;
  }
  return false;
}

export interface ProviderExecutorOptions {
  registry: ProviderRegistry;
  kvStore: ManagedKVStore;
  cache: BoundedTTLCache;
  timeoutMs: number;
  concurrencyLimit: number;
  urlsJsonPath?: string;
  checkDns?: boolean;
  dnsLookup?: DnsLookupFn;
  axiosTransport?: any;
  logger?: Logger;
}

export class ProviderExecutor {
  private readonly semaphore: Semaphore;
  readonly netMirrorCoordinator: NetMirrorSessionCoordinator;

  constructor(private readonly options: ProviderExecutorOptions) {
    this.semaphore = new Semaphore(options.concurrencyLimit);
    this.netMirrorCoordinator = new NetMirrorSessionCoordinator({
      kvStore: options.kvStore,
      urlsJsonPath: options.urlsJsonPath || "urls.json",
      checkDns: options.checkDns,
      dnsLookup: options.dnsLookup,
      axiosTransport: options.axiosTransport,
      logger: options.logger,
    });
  }

  get inFlightCount(): number {
    return this.semaphore.inFlight;
  }

  private async runWithGuard<T>(
    provider: LoadedProvider,
    operation: string,
    fn: (ctx: ReturnType<typeof createRequestProviderContext>, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    if (!this.semaphore.tryAcquire()) {
      throw new ProviderConcurrencyError();
    }

    const start = Date.now();
    const effectiveTimeoutMs = this.netMirrorCoordinator.effectiveTimeoutMs(
      provider.id,
      this.options.timeoutMs,
    );
    const controller = new AbortController();
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new ProviderTimeoutError(provider.id, operation, effectiveTimeoutMs));
    }, effectiveTimeoutMs);

    const scopedKv = this.netMirrorCoordinator.scopedKvForProvider(provider.id);
    const ctx = createRequestProviderContext({
      providerId: provider.id,
      kvStore: scopedKv,
      timeoutMs: effectiveTimeoutMs,
      signal: controller.signal,
      urlsJsonPath: this.options.urlsJsonPath,
      checkDns: this.options.checkDns,
      dnsLookup: this.options.dnsLookup,
      axiosTransport: this.options.axiosTransport,
    });

    const fetchTrace: { active: boolean; sawChallenge?: boolean } = {
      active: true,
      sawChallenge: false,
    };

    try {
      const timeoutPromise = new Promise<never>((_, reject) => {
        controller.signal.addEventListener(
          "abort",
          () => {
            reject(
              timedOut
                ? new ProviderTimeoutError(provider.id, operation, effectiveTimeoutMs)
                : new Error("Request aborted"),
            );
          },
          { once: true },
        );
      });

      const result = await providerFetchStorage.run(fetchTrace, () =>
        Promise.race([
          (async () => {
            if (isNetMirrorProvider(provider.id) && operation !== "catalog" && operation !== "genres") {
              await this.netMirrorCoordinator.ensureSession(provider.id, controller.signal);
            }
            return fn(ctx, controller.signal);
          })(),
          timeoutPromise,
        ]),
      );
      const latencyMs = Date.now() - start;

      this.options.registry.recordExecution(provider.id, {
        operation,
        latencyMs,
        status: "operational",
      });

      return result;
    } catch (error: any) {
      const latencyMs = Date.now() - start;
      const mapped = this.classifyError(
        provider,
        operation,
        error,
        timedOut,
        Boolean(fetchTrace.sawChallenge),
        effectiveTimeoutMs,
      );

      this.options.registry.recordExecution(provider.id, {
        operation,
        latencyMs,
        status:
          mapped instanceof UnsupportedCapabilityError
            ? "unsupported"
            : "degraded",
        errorCode: mapped.code,
        errorMessage: mapped.message,
      });

      this.options.logger?.warn("Provider execution failed", {
        provider: provider.id,
        operation,
        code: mapped.code,
        latencyMs,
        error: mapped.message,
      });

      throw mapped;
    } finally {
      clearTimeout(timer);
      this.semaphore.release();
    }
  }

  private classifyError(
    provider: LoadedProvider,
    operation: string,
    error: unknown,
    timedOut: boolean,
    sawChallenge = false,
    effectiveTimeoutMs = this.options.timeoutMs,
  ): AppError {
    if (error instanceof AppError) {
      return error;
    }
    if (timedOut || (error as any)?.name === "AbortError" || (error as any)?.code === "ECONNABORTED") {
      return new ProviderTimeoutError(provider.id, operation, effectiveTimeoutMs);
    }
    if (error instanceof ForbiddenHostError) {
      return error;
    }
    if (
      isWebViewUnsupportedError(error) ||
      (sawChallenge && provider.capabilities.requiresWebView !== "none")
    ) {
      return new UnsupportedCapabilityError(
        `Provider '${provider.id}' requires interactive Vega WebView verification or app-only linking during ${operation}, which is unsupported in headless server mode.`,
        { provider: provider.id, operation, capability: "openWebView" },
      );
    }

    const rawMessage =
      error instanceof Error ? error.message : String(error || "Unknown error");
    return new UpstreamProviderError(
      provider.id,
      operation,
      redactStringSecrets(rawMessage),
    );
  }

  async getCatalog(providerId: string) {
    const provider = this.options.registry.requireEnabled(providerId);
    const catalogMod = provider.loadedModules.catalog;
    if (!catalogMod || catalogMod.catalog === undefined) {
      throw new UnsupportedCapabilityError(
        `Provider '${provider.id}' does not expose a catalog module`,
        { provider: provider.id, capability: "catalog" },
      );
    }

    const cacheKey = `catalog:${provider.id}`;
    const cached = this.options.cache.get<unknown[]>(cacheKey);
    if (cached) {
      return { provider, data: cached, cached: true };
    }

    const data = await this.runWithGuard(provider, "catalog", async (ctx, signal) => {
      const raw =
        typeof catalogMod.catalog === "function"
          ? await catalogMod.catalog({ providerContext: ctx, signal })
          : catalogMod.catalog;
      return normalizeCatalog(raw);
    });

    this.options.cache.set(cacheKey, data, CACHE_TTLS.CATALOG);
    return { provider, data, cached: false };
  }

  async getGenres(providerId: string) {
    const provider = this.options.registry.requireEnabled(providerId);
    const catalogMod = provider.loadedModules.catalog;
    if (!catalogMod || catalogMod.genres === undefined) {
      throw new UnsupportedCapabilityError(
        `Provider '${provider.id}' does not export genres`,
        { provider: provider.id, capability: "genres" },
      );
    }

    const cacheKey = `genres:${provider.id}`;
    const cached = this.options.cache.get<unknown[]>(cacheKey);
    if (cached) {
      return { provider, data: cached, cached: true };
    }

    const data = await this.runWithGuard(provider, "genres", async (ctx, signal) => {
      const raw =
        typeof catalogMod.genres === "function"
          ? await catalogMod.genres({ providerContext: ctx, signal })
          : catalogMod.genres;
      return normalizeCatalog(raw);
    });

    this.options.cache.set(cacheKey, data, CACHE_TTLS.GENRES);
    return { provider, data, cached: false };
  }

  async getPosts(providerId: string, filter: string, page: number) {
    const provider = this.options.registry.requireEnabled(providerId);
    const postsMod = provider.loadedModules.posts;
    if (typeof postsMod?.getPosts !== "function") {
      throw new UnsupportedCapabilityError(
        `Provider '${provider.id}' does not support catalog posts`,
        { provider: provider.id, capability: "posts" },
      );
    }

    const cacheKey = `posts:${provider.id}:${filter}:${page}`;
    const cached = this.options.cache.get<unknown[]>(cacheKey);
    if (cached) {
      return { provider, data: cached, cached: true };
    }

    const data = await this.runWithGuard(provider, "getPosts", async (ctx, signal) => {
      const raw = await postsMod.getPosts({
        filter,
        page,
        providerValue: provider.id,
        signal,
        providerContext: ctx,
      });
      return normalizePosts(raw);
    });

    this.options.cache.set(cacheKey, data, CACHE_TTLS.POSTS);
    return { provider, data, cached: false };
  }

  async getSearchPosts(providerId: string, searchQuery: string, page: number) {
    const provider = this.options.registry.requireEnabled(providerId);
    const postsMod = provider.loadedModules.posts;
    if (typeof postsMod?.getSearchPosts !== "function") {
      throw new UnsupportedCapabilityError(
        `Provider '${provider.id}' does not support search`,
        { provider: provider.id, capability: "search" },
      );
    }

    const cacheKey = `search:${provider.id}:${searchQuery}:${page}`;
    const cached = this.options.cache.get<unknown[]>(cacheKey);
    if (cached) {
      return { provider, data: cached, cached: true };
    }

    const data = await this.runWithGuard(provider, "getSearchPosts", async (ctx, signal) => {
      const raw = await postsMod.getSearchPosts({
        searchQuery,
        page,
        providerValue: provider.id,
        signal,
        providerContext: ctx,
      });
      return normalizePosts(raw);
    });

    this.options.cache.set(cacheKey, data, CACHE_TTLS.SEARCH);
    return { provider, data, cached: false };
  }

  async getMeta(providerId: string, link: string) {
    const provider = this.options.registry.requireEnabled(providerId);
    const metaMod = provider.loadedModules.meta;
    if (typeof metaMod?.getMeta !== "function") {
      throw new UnsupportedCapabilityError(
        `Provider '${provider.id}' does not support metadata extraction`,
        { provider: provider.id, capability: "meta" },
      );
    }

    const cacheKey = `meta:${provider.id}:${link}`;
    const cached = this.options.cache.get<Record<string, unknown> | null>(cacheKey);
    if (cached) {
      return { provider, data: cached, cached: true };
    }

    const data = await this.runWithGuard(provider, "getMeta", async (ctx) => {
      const raw = await metaMod.getMeta({
        link,
        provider: provider.id,
        providerContext: ctx,
      });
      const normalized = normalizeMeta(raw);
      if (!normalized) {
        throw new UpstreamProviderError(
          provider.id,
          "getMeta",
          "Provider returned empty or invalid metadata",
        );
      }
      return normalized;
    });

    this.options.cache.set(cacheKey, data, CACHE_TTLS.META);
    return { provider, data, cached: false };
  }

  async getEpisodes(providerId: string, url: string) {
    const provider = this.options.registry.requireEnabled(providerId);
    const episodesMod = provider.loadedModules.episodes;
    if (typeof episodesMod?.getEpisodes !== "function") {
      throw new UnsupportedCapabilityError(
        `Provider '${provider.id}' does not expose dynamic episode lists`,
        { provider: provider.id, capability: "episodes" },
      );
    }

    const cacheKey = `episodes:${provider.id}:${url}`;
    const cached = this.options.cache.get<unknown[]>(cacheKey);
    if (cached) {
      return { provider, data: cached, cached: true };
    }

    const data = await this.runWithGuard(provider, "getEpisodes", async (ctx) => {
      const raw = await episodesMod.getEpisodes({
        url,
        providerContext: ctx,
      });
      return normalizeEpisodes(raw);
    });

    this.options.cache.set(cacheKey, data, CACHE_TTLS.EPISODES);
    return { provider, data, cached: false };
  }

  async getStream(providerId: string, link: string, type: string, isDownload: boolean) {
    const provider = this.options.registry.requireEnabled(providerId);
    const streamMod = provider.loadedModules.stream;
    if (typeof streamMod?.getStream !== "function") {
      throw new UnsupportedCapabilityError(
        `Provider '${provider.id}' does not support stream resolution`,
        { provider: provider.id, capability: "stream" },
      );
    }

    // Stream URLs are intentionally NEVER persistently cached so signed URLs stay fresh.
    const data = await this.runWithGuard(provider, "getStream", async (ctx, signal) => {
      const raw = await streamMod.getStream({
        link,
        type,
        signal,
        providerContext: ctx,
        isDownload,
      });
      return normalizeStreams(raw, { isDownload });
    });

    return { provider, data, cached: false };
  }
}
