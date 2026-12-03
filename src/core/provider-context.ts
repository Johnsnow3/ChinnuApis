import axios, { AxiosError, AxiosRequestConfig, AxiosResponse, AxiosStatic } from "axios";
import { AsyncLocalStorage } from "async_hooks";
import * as cheerio from "cheerio";
import dns from "dns";
import fs from "fs";
import http from "http";
import https from "https";
import path from "path";
import { ForbiddenHostError } from "./errors";
import { DnsLookupFn, isPrivateOrReservedIp, validateOutgoingUrl } from "../services/ssrf-guard";
import { KVStore } from "../storage/kv-store.interface";

export const DEFAULT_COMMON_HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7",
  "Accept-Language": "en-US,en;q=0.9",
  "sec-ch-ua":
    '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
  "sec-ch-ua-mobile": "?0",
  "sec-ch-ua-platform": '"Windows"',
  "Sec-Fetch-Dest": "document",
  "Sec-Fetch-Mode": "navigate",
  "Sec-Fetch-Site": "none",
  "Sec-Fetch-User": "?1",
  "Upgrade-Insecure-Requests": "1",
  "Cache-Control": "max-age=0",
};

const UPSTREAM_URLS_REGEX =
  /^https:\/\/raw\.githubusercontent\.com\/Zenda-Cross\/vega-providers\/(?:refs\/heads\/)?main\/urls\.json$/i;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function createSafeLookup(dnsLookup?: DnsLookupFn) {
  return (
    hostname: string,
    options: any,
    callback?: (err: NodeJS.ErrnoException | null, address: any, family?: number) => void,
  ) => {
    const cb = typeof options === "function" ? options : callback!;
    const opts = typeof options === "function" ? {} : options || {};

    const verifyAndRespond = (
      records: Array<{ address: string; family: number }>,
    ) => {
      for (const rec of records) {
        if (isPrivateOrReservedIp(rec.address)) {
          cb(
            new ForbiddenHostError(
              `Socket connection to private or reserved IP address for '${hostname}' is blocked`,
              { host: hostname },
            ) as unknown as NodeJS.ErrnoException,
            undefined,
          );
          return;
        }
      }
      if (opts.all) {
        cb(null, records);
      } else if (records[0]) {
        cb(null, records[0].address, records[0].family);
      } else {
        cb(new Error(`No DNS records for ${hostname}`) as NodeJS.ErrnoException, undefined);
      }
    };

    if (dnsLookup) {
      dnsLookup(hostname)
        .then(verifyAndRespond)
        .catch((err) => cb(err as NodeJS.ErrnoException, undefined));
      return;
    }

    dns.lookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
      if (err) {
        cb(err, undefined);
        return;
      }
      const list = Array.isArray(addresses)
        ? addresses
        : [{ address: String(addresses), family: 4 }];
      verifyAndRespond(list);
    });
  };
}

function stripSensitiveCrossOriginHeaders(
  headers: Record<string, any> | undefined,
): Record<string, any> {
  if (!headers) return {};
  const next: Record<string, any> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (/^(authorization|cookie|proxy-authorization|x-api-key)$/i.test(k)) {
      continue;
    }
    next[k] = v;
  }
  return next;
}

export interface SafeTransportOptions {
  timeoutMs: number;
  urlsJsonPath: string;
  signal?: AbortSignal;
  checkDns?: boolean;
  dnsLookup?: DnsLookupFn;
  axiosTransport?: (config: AxiosRequestConfig) => Promise<AxiosResponse>;
}

function combineSignals(
  ...signals: Array<AbortSignal | undefined>
): AbortSignal | undefined {
  const valid = signals.filter((s): s is AbortSignal => Boolean(s));
  if (valid.length === 0) return undefined;
  if (valid.length === 1) return valid[0];
  return AbortSignal.any(valid);
}

export function createSafeAxios(options: SafeTransportOptions): AxiosStatic {
  const safeLookup = createSafeLookup(options.dnsLookup);
  const httpAgent = new http.Agent({ keepAlive: false, lookup: safeLookup as any });
  const httpsAgent = new https.Agent({ keepAlive: false, lookup: safeLookup as any });

  const baseInstance = axios.create({
    timeout: options.timeoutMs,
    maxRedirects: 0,
    httpAgent,
    httpsAgent,
  });

  async function executeRequest(
    configOrUrl: string | AxiosRequestConfig,
    extraConfig?: AxiosRequestConfig,
  ): Promise<AxiosResponse> {
    const initialConfig: AxiosRequestConfig =
      typeof configOrUrl === "string"
        ? { ...(extraConfig || {}), url: configOrUrl }
        : { ...configOrUrl };

    const userValidateStatus =
      initialConfig.validateStatus ?? ((status: number) => status >= 200 && status < 300);
    const maxRedirects =
      typeof initialConfig.maxRedirects === "number" ? initialConfig.maxRedirects : 5;

    let currentUrl = initialConfig.url || "";
    if (initialConfig.baseURL && !/^https?:\/\//i.test(currentUrl)) {
      currentUrl = new URL(currentUrl, initialConfig.baseURL).href;
    }

    let method = (initialConfig.method || "get").toUpperCase();
    let data = initialConfig.data;
    let headers: Record<string, any> = {
      ...((initialConfig.headers as Record<string, any>) || {}),
    };

    let redirectsFollowed = 0;

    while (true) {
      const validated = await validateOutgoingUrl(currentUrl, {
        checkDns: options.checkDns,
        dnsLookup: options.dnsLookup,
      });

      const stepConfig: AxiosRequestConfig = {
        ...initialConfig,
        url: validated.href,
        baseURL: undefined,
        method,
        data,
        headers,
        signal: combineSignals(options.signal, initialConfig.signal as AbortSignal | undefined),
        timeout: Math.min(initialConfig.timeout || options.timeoutMs, options.timeoutMs),
        maxRedirects: 0,
        validateStatus: () => true,
      };

      const response = options.axiosTransport
        ? await options.axiosTransport(stepConfig)
        : await baseInstance.request(stepConfig);

      const location =
        response.headers?.location || response.headers?.Location;

      if (
        REDIRECT_STATUSES.has(response.status) &&
        location &&
        maxRedirects > 0
      ) {
        if (redirectsFollowed >= maxRedirects) {
          throw new AxiosError(
            `Maximum number of redirects (${maxRedirects}) exceeded`,
            "ERR_FR_TOO_MANY_REDIRECTS",
            stepConfig as any,
            response.request,
            response,
          );
        }

        const nextUrl = new URL(String(location), validated.href);
        await validateOutgoingUrl(nextUrl.href, {
          checkDns: options.checkDns,
          dnsLookup: options.dnsLookup,
        });

        if (nextUrl.origin !== validated.origin) {
          headers = stripSensitiveCrossOriginHeaders(headers);
        }

        if (
          response.status === 303 ||
          ((response.status === 301 || response.status === 302) && method === "POST")
        ) {
          method = "GET";
          data = undefined;
        }

        currentUrl = nextUrl.href;
        redirectsFollowed++;
        continue;
      }

      // Attach final URL for providers that inspect responseUrl
      if (response.request && typeof response.request === "object") {
        response.request.res = response.request.res || {};
        response.request.res.responseUrl = response.request.res.responseUrl || validated.href;
      }
      if (response.config) {
        response.config.url = validated.href;
      }

      if (!userValidateStatus(response.status)) {
        const store = providerFetchStorage.getStore();
        if (
          store &&
          isCloudflareChallengeResponse(
            response.status,
            response.headers as any,
            response.data,
          )
        ) {
          store.sawChallenge = true;
        }
        throw new AxiosError(
          `Request failed with status code ${response.status}`,
          response.status >= 500 ? "ERR_BAD_RESPONSE" : "ERR_BAD_REQUEST",
          stepConfig as any,
          response.request,
          response,
        );
      }

      const store = providerFetchStorage.getStore();
      if (
        store &&
        isCloudflareChallengeResponse(
          response.status,
          response.headers as any,
          response.data,
        )
      ) {
        store.sawChallenge = true;
      }

      return response;
    }
  }

  const callable: any = (
    urlOrConfig: string | AxiosRequestConfig,
    config?: AxiosRequestConfig,
  ) => executeRequest(urlOrConfig, config);

  callable.request = (config: AxiosRequestConfig) => executeRequest(config);
  callable.get = (url: string, config?: AxiosRequestConfig) =>
    executeRequest(url, { ...config, method: "get" });
  callable.delete = (url: string, config?: AxiosRequestConfig) =>
    executeRequest(url, { ...config, method: "delete" });
  callable.head = (url: string, config?: AxiosRequestConfig) =>
    executeRequest(url, { ...config, method: "head" });
  callable.options = (url: string, config?: AxiosRequestConfig) =>
    executeRequest(url, { ...config, method: "options" });
  callable.post = (url: string, data?: any, config?: AxiosRequestConfig) =>
    executeRequest(url, { ...config, method: "post", data });
  callable.put = (url: string, data?: any, config?: AxiosRequestConfig) =>
    executeRequest(url, { ...config, method: "put", data });
  callable.patch = (url: string, data?: any, config?: AxiosRequestConfig) =>
    executeRequest(url, { ...config, method: "patch", data });
  callable.defaults = baseInstance.defaults;
  callable.interceptors = baseInstance.interceptors;
  callable.isAxiosError = axios.isAxiosError;
  callable.create = () => callable;

  return callable as AxiosStatic;
}

let globalFetchInstalled = false;
const originalGlobalFetch = globalThis.fetch.bind(globalThis);
export const providerFetchStorage = new AsyncLocalStorage<{
  active: boolean;
  sawChallenge?: boolean;
}>();

export function isCloudflareChallengeResponse(
  status: number,
  headers: Record<string, any> | Headers | undefined,
  body: unknown,
): boolean {
  if (status !== 403 && status !== 503 && status !== 200) return false;
  let cfMitigated = "";
  if (headers) {
    if (typeof (headers as Headers).get === "function") {
      cfMitigated = (headers as Headers).get("cf-mitigated") || "";
    } else {
      cfMitigated =
        (headers as Record<string, any>)["cf-mitigated"] ||
        (headers as Record<string, any>)["Cf-Mitigated"] ||
        "";
    }
  }
  if (String(cfMitigated).toLowerCase() === "challenge") return true;
  if (typeof body !== "string") return false;
  return /<title>\s*(?:Just a moment|Attention Required)[^<]*<\/title>|id=["'](?:challenge-form|cf-challenge-running)["']|challenges\.cloudflare\.com/i.test(
    body,
  );
}

export function getNativeFetch(): typeof globalThis.fetch {
  return originalGlobalFetch;
}

export function createSafeFetch(options: SafeTransportOptions): typeof globalThis.fetch {
  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;

    if (UPSTREAM_URLS_REGEX.test(rawUrl) && fs.existsSync(options.urlsJsonPath)) {
      const content = fs.readFileSync(options.urlsJsonPath, "utf8");
      return new Response(content, {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    const manualRedirectRequested = init?.redirect === "manual";
    const maxRedirects = manualRedirectRequested ? 0 : 5;
    let currentUrl = rawUrl;
    let method = (init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
    let body = init?.body;
    let headers = new Headers(
      init?.headers || (input instanceof Request ? input.headers : undefined),
    );
    let hops = 0;

    while (true) {
      const validated = await validateOutgoingUrl(currentUrl, {
        checkDns: options.checkDns,
        dnsLookup: options.dnsLookup,
      });

      const timeoutSignal = AbortSignal.timeout(options.timeoutMs);
      const signal = init?.signal
        ? AbortSignal.any([init.signal, timeoutSignal])
        : timeoutSignal;

      const response = await originalGlobalFetch(validated.href, {
        ...init,
        method,
        body,
        headers,
        redirect: "manual",
        signal,
      });

      const location = response.headers.get("location");
      if (REDIRECT_STATUSES.has(response.status) && location && maxRedirects > 0) {
        if (hops >= maxRedirects) {
          throw new Error(`Too many redirects (${maxRedirects}) for ${validated.href}`);
        }
        const nextUrl = new URL(location, validated.href);
        await validateOutgoingUrl(nextUrl.href, {
          checkDns: options.checkDns,
          dnsLookup: options.dnsLookup,
        });

        if (nextUrl.origin !== validated.origin) {
          headers.delete("authorization");
          headers.delete("cookie");
          headers.delete("proxy-authorization");
          headers.delete("x-api-key");
        }

        if (
          response.status === 303 ||
          ((response.status === 301 || response.status === 302) && method === "POST")
        ) {
          method = "GET";
          body = undefined;
        }

        currentUrl = nextUrl.href;
        hops++;
        continue;
      }

      if (response.status === 403 || response.status === 503 || response.status === 200) {
        const store = providerFetchStorage.getStore();
        if (store) {
          if (response.headers.get("cf-mitigated")?.toLowerCase() === "challenge") {
            store.sawChallenge = true;
          } else if (response.status === 403 || response.status === 503) {
            const text = await response.clone().text().catch(() => "");
            if (isCloudflareChallengeResponse(response.status, response.headers, text)) {
              store.sawChallenge = true;
            }
          }
        }
      }

      return response;
    }
  };
}

export function installSafeGlobalFetch(options: SafeTransportOptions): void {
  if (globalFetchInstalled) return;
  const safeFetch = createSafeFetch(options);
  globalThis.fetch = (input: string | URL | Request, init?: RequestInit) => {
    const scope = providerFetchStorage.getStore();
    if (scope?.active) {
      return safeFetch(input, init);
    }
    return originalGlobalFetch(input, init);
  };
  globalFetchInstalled = true;
}

export interface RequestProviderContextOptions {
  providerId: string;
  kvStore: KVStore;
  timeoutMs: number;
  signal?: AbortSignal;
  urlsJsonPath?: string;
  checkDns?: boolean;
  dnsLookup?: DnsLookupFn;
  axiosTransport?: (config: AxiosRequestConfig) => Promise<AxiosResponse>;
}

export function createRequestProviderContext(
  options: RequestProviderContextOptions,
) {
  const safeAxios = createSafeAxios({
    timeoutMs: options.timeoutMs,
    urlsJsonPath: options.urlsJsonPath || path.join(process.cwd(), "urls.json"),
    signal: options.signal,
    checkDns: options.checkDns,
    dnsLookup: options.dnsLookup,
    axiosTransport: options.axiosTransport,
  });

  return {
    axios: safeAxios,
    cheerio,
    commonHeaders: { ...DEFAULT_COMMON_HEADERS },
    kvStore: options.kvStore,
    // Interactive WebView dialogs are app-only and unavailable in Railway Node runtime.
    openWebView: undefined as any,
    Aes: {},
  };
}
