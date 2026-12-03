import { createSafeAxios } from "./provider-context";
import { Logger } from "../services/logger";
import { DnsLookupFn } from "../services/ssrf-guard";
import { KVStore, ManagedKVStore } from "../storage/kv-store.interface";

export const NETMIRROR_PROVIDER_IDS = new Set([
  "netflixMirror",
  "primeMirror",
  "disneyMirror",
]);

const SHARED_SESSION_NAMESPACE = "netmirror-shared";
const SHARED_SESSION_KEYS = new Set(["t_hash_t", "t_hash_t_data", "newtv_api_base"]);
const DEFAULT_NETMIRROR_BASE_URL = "https://net52.cc";
const TOKEN_MAX_AGE_MS = 11 * 60 * 60 * 1000; // Refresh slightly before 12h expiry
const UNLOCK_TIMEOUT_MS = 50000;
const APP_USER_AGENT =
  "Mozilla/5.0 (Linux; Android 13; Pixel 5 Build/TQ3A.230901.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/144.0.7559.132 Safari/537.36 /OS.Gatu v3.0";

export function isNetMirrorProvider(providerId: string): boolean {
  return NETMIRROR_PROVIDER_IDS.has(providerId);
}

function isUsableSessionToken(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  let token = value.trim();
  try {
    token = decodeURIComponent(token);
  } catch {}
  if (token.includes("::99")) return undefined;
  const timestamp = token.split("::")[2];
  if (
    timestamp &&
    /^\d{10}$/.test(timestamp) &&
    Date.now() / 1000 - Number(timestamp) >= 43200
  ) {
    return undefined;
  }
  return token;
}

export interface NetMirrorCoordinatorOptions {
  kvStore: ManagedKVStore;
  urlsJsonPath: string;
  checkDns?: boolean;
  dnsLookup?: DnsLookupFn;
  axiosTransport?: any;
  logger?: Logger;
}

export class NetMirrorSessionCoordinator {
  private readonly sharedStore: KVStore;
  private readonly inFlightUnlocks = new Map<string, Promise<string | undefined>>();
  private readonly activeControllers = new Set<AbortController>();
  private stopped = false;

  constructor(private readonly options: NetMirrorCoordinatorOptions) {
    this.sharedStore = options.kvStore.scope(SHARED_SESSION_NAMESPACE);
  }

  scopedKvForProvider(providerId: string): KVStore {
    const ownStore = this.options.kvStore.scope(providerId);
    if (!isNetMirrorProvider(providerId)) {
      return ownStore;
    }

    const sharedStore = this.sharedStore;
    return {
      async get<T = unknown>(key: string): Promise<T | undefined> {
        const ownVal = await ownStore.get<T>(key);
        if (ownVal !== undefined) return ownVal;
        if (SHARED_SESSION_KEYS.has(key)) {
          const override = await ownStore.get<string>("baseUrlOverride");
          if (!override || !override.trim().startsWith("http")) {
            return sharedStore.get<T>(key);
          }
        }
        return undefined;
      },
      async set(key: string, value: unknown, ttlSeconds?: number): Promise<void> {
        await ownStore.set(key, value, ttlSeconds);
        if (SHARED_SESSION_KEYS.has(key)) {
          const override = await ownStore.get<string>("baseUrlOverride");
          if (!override || !override.trim().startsWith("http")) {
            await sharedStore.set(key, value, ttlSeconds);
          }
        }
      },
      async delete(key: string): Promise<boolean> {
        const deletedOwn = await ownStore.delete(key);
        let deletedShared = false;
        if (SHARED_SESSION_KEYS.has(key)) {
          const override = await ownStore.get<string>("baseUrlOverride");
          if (!override || !override.trim().startsWith("http")) {
            deletedShared = await sharedStore.delete(key);
          }
        }
        return deletedOwn || deletedShared;
      },
      keys: () => ownStore.keys(),
      clear: () => ownStore.clear(),
    };
  }

  effectiveTimeoutMs(providerId: string, configuredTimeoutMs: number): number {
    if (!isNetMirrorProvider(providerId)) {
      return configuredTimeoutMs;
    }
    // Preserve short unit-test timeouts (< 5s), while ensuring production
    // defaults (e.g. 30s) allow NetMirror's ~40s upstream unlock loop to finish.
    if (configuredTimeoutMs < 5000) {
      return configuredTimeoutMs;
    }
    return Math.max(configuredTimeoutMs, 55000);
  }

  private async resolveBaseUrl(providerId: string): Promise<string> {
    try {
      const override = await this.options.kvStore
        .scope(providerId)
        .get<string>("baseUrlOverride");
      if (override && override.trim().startsWith("http")) {
        return override.trim().replace(/\/+$/, "");
      }
    } catch {}
    return DEFAULT_NETMIRROR_BASE_URL;
  }

  private async getCachedToken(providerId: string): Promise<string | undefined> {
    const store = this.scopedKvForProvider(providerId);
    try {
      const cached = await store.get<{ token: string; ts: number }>("t_hash_t_data");
      if (cached && Date.now() - cached.ts < TOKEN_MAX_AGE_MS) {
        const usable = isUsableSessionToken(cached.token);
        if (usable) return usable;
      }
      const raw = await store.get<string>("t_hash_t");
      return isUsableSessionToken(raw);
    } catch {
      return undefined;
    }
  }

  async ensureSession(
    providerId: string,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    if (!isNetMirrorProvider(providerId)) return undefined;

    const existing = await this.getCachedToken(providerId);
    if (existing) return existing;

    const baseUrl = await this.resolveBaseUrl(providerId);
    let unlockPromise = this.inFlightUnlocks.get(baseUrl);
    if (!unlockPromise) {
      unlockPromise = this.performUnlock(baseUrl, providerId).finally(() => {
        this.inFlightUnlocks.delete(baseUrl);
      });
      this.inFlightUnlocks.set(baseUrl, unlockPromise);
    }

    if (!signal) {
      return unlockPromise;
    }

    return Promise.race([
      unlockPromise,
      new Promise<undefined>((_resolve, reject) => {
        if (signal.aborted) {
          reject(signal.reason || new Error("Request aborted"));
          return;
        }
        signal.addEventListener(
          "abort",
          () => reject(signal.reason || new Error("Request aborted")),
          { once: true },
        );
      }),
    ]);
  }

  warmUp(): void {
    if (this.stopped) return;
    void this.ensureSession("netflixMirror").catch((err: any) => {
      this.options.logger?.debug("NetMirror background warm-up skipped", {
        error: err?.message,
      });
    });
  }

  stop(): void {
    this.stopped = true;
    for (const controller of this.activeControllers) {
      controller.abort(new Error("Server shutting down"));
    }
    this.activeControllers.clear();
  }

  private async performUnlock(
    baseUrl: string,
    providerId: string,
  ): Promise<string | undefined> {
    if (this.stopped) return undefined;
    const controller = new AbortController();
    this.activeControllers.add(controller);
    const timer = setTimeout(() => controller.abort(), UNLOCK_TIMEOUT_MS);
    timer.unref?.();

    const safeAxios = createSafeAxios({
      timeoutMs: 10000,
      urlsJsonPath: this.options.urlsJsonPath,
      signal: controller.signal,
      checkDns: this.options.checkDns,
      dnsLookup: this.options.dnsLookup,
      axiosTransport: this.options.axiosTransport,
    });

    try {
      const homeRes = await safeAxios.get(`${baseUrl}/mobile/home?app=1`, {
        headers: {
          "User-Agent": APP_USER_AGENT,
          "X-Requested-With": "com.netmirror.app",
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        },
        timeout: 8000,
      });

      const setCookies =
        homeRes.headers?.["set-cookie"] || homeRes.headers?.["x-set-cookie"] || [];
      const cookiesArr = Array.isArray(setCookies) ? setCookies : [setCookies];
      const initialCookie = cookiesArr
        .map((c: string) => String(c).split(";")[0])
        .filter(Boolean)
        .join("; ");

      for (const cookie of cookiesArr) {
        const token = isUsableSessionToken(String(cookie).match(/t_hash_t=([^;]+)/)?.[1]);
        if (token) {
          await this.saveToken(providerId, baseUrl, token);
          return token;
        }
      }

      const html = typeof homeRes.data === "string" ? homeRes.data : "";
      const addhash = html.match(/data-addhash=["']([^"']+)["']/)?.[1];
      if (!addhash) return undefined;

      const hostDomain = baseUrl.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
      const userverUrl = `https://userver.${hostDomain}/?hee5=${addhash}&a=y&t=${Math.random()}`;
      await safeAxios
        .get(userverUrl, {
          headers: {
            "User-Agent": APP_USER_AGENT,
            Referer: `${baseUrl}/mobile/home?app=1`,
            Cookie: initialCookie,
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          },
          maxRedirects: 0,
          validateStatus: () => true,
          timeout: 5000,
        })
        .catch(() => {});

      const pollCookie = [
        "ext_name=ojplmecpdpgccookcobabopnaifgidhf",
        `addhash=${encodeURIComponent(addhash)}`,
        initialCookie,
      ]
        .filter(Boolean)
        .join("; ");

      const startTime = Date.now();
      let verifiedToken: string | undefined;

      while (Date.now() - startTime < 45000 && !controller.signal.aborted) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        if (controller.signal.aborted) break;

        try {
          const vRes = await safeAxios.post(
            `${baseUrl}/mobile/verify2.php`,
            `verify=${encodeURIComponent(addhash)}`,
            {
              headers: {
                "User-Agent": APP_USER_AGENT,
                "X-Requested-With": "XMLHttpRequest",
                "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
                Referer: `${baseUrl}/mobile/home`,
                Origin: baseUrl,
                Cookie: pollCookie,
              },
              validateStatus: () => true,
              timeout: 5000,
            },
          );

          const vSetCookies =
            vRes.headers?.["set-cookie"] || vRes.headers?.["x-set-cookie"] || [];
          const vCookiesArr = Array.isArray(vSetCookies) ? vSetCookies : [vSetCookies];
          for (const sc of vCookiesArr) {
            if (typeof sc === "string" && sc.includes("t_hash_t=")) {
              const tokenMatch = sc.match(/t_hash_t=([^;]+)/);
              const candidate = tokenMatch?.[1]
                ? isUsableSessionToken(tokenMatch[1])
                : undefined;
              if (candidate) {
                verifiedToken = candidate;
                break;
              }
            }
          }

          if (verifiedToken) break;

          if (vRes.data?.statusup === "All Done") {
            const reloadRes = await safeAxios
              .get(`${baseUrl}/mobile/home?app=1`, {
                headers: {
                  "User-Agent": APP_USER_AGENT,
                  "X-Requested-With": "com.netmirror.app",
                  Cookie: pollCookie,
                },
                timeout: 6000,
              })
              .catch(() => null);

            const rSetCookies =
              reloadRes?.headers?.["set-cookie"] ||
              reloadRes?.headers?.["x-set-cookie"] ||
              [];
            const rCookiesArr = Array.isArray(rSetCookies)
              ? rSetCookies
              : [rSetCookies];
            for (const sc of rCookiesArr) {
              if (typeof sc === "string" && sc.includes("t_hash_t=")) {
                const tokenMatch = sc.match(/t_hash_t=([^;]+)/);
                const candidate = tokenMatch?.[1]
                  ? isUsableSessionToken(tokenMatch[1])
                  : undefined;
                if (candidate) {
                  verifiedToken = candidate;
                  break;
                }
              }
            }
            break;
          }
        } catch {}
      }

      if (verifiedToken) {
        await this.saveToken(providerId, baseUrl, verifiedToken);
        this.options.logger?.info("Unlocked NetMirror mobile session", {
          provider: providerId,
          elapsedMs: Date.now() - startTime,
        });
      }

      return verifiedToken;
    } catch (error: any) {
      this.options.logger?.warn("NetMirror mobile session unlock failed", {
        provider: providerId,
        error: error?.message,
      });
      return undefined;
    } finally {
      clearTimeout(timer);
      this.activeControllers.delete(controller);
    }
  }

  private async saveToken(
    providerId: string,
    baseUrl: string,
    token: string,
  ): Promise<void> {
    const data = { token, ts: Date.now() };
    const store = this.scopedKvForProvider(providerId);
    await store.set("t_hash_t", token);
    await store.set("t_hash_t_data", data);
    if (baseUrl === DEFAULT_NETMIRROR_BASE_URL) {
      await this.sharedStore.set("t_hash_t", token);
      await this.sharedStore.set("t_hash_t_data", data);
    }
  }
}
