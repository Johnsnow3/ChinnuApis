import dns from "dns";
import net from "net";
import { ForbiddenHostError, ValidationError } from "../core/errors";

export type DnsLookupFn = (
  hostname: string,
) => Promise<Array<{ address: string; family: number }>>;

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata.google.internal",
  "metadata.goog",
  "metadata.azure.com",
  "169.254.169.254",
  "100.100.100.200",
]);

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let num = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return null;
    num = (num << 8) | octet;
  }
  return num >>> 0;
}

function inCidr4(ipInt: number, baseIp: string, maskBits: number): boolean {
  const baseInt = ipv4ToInt(baseIp);
  if (baseInt === null) return false;
  const mask = maskBits === 0 ? 0 : (~0 << (32 - maskBits)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  const ipVersion = net.isIP(ip);
  if (ipVersion === 4) {
    const ipInt = ipv4ToInt(ip);
    if (ipInt === null) return true;
    return (
      inCidr4(ipInt, "0.0.0.0", 8) ||
      inCidr4(ipInt, "10.0.0.0", 8) ||
      inCidr4(ipInt, "100.64.0.0", 10) ||
      inCidr4(ipInt, "127.0.0.0", 8) ||
      inCidr4(ipInt, "169.254.0.0", 16) ||
      inCidr4(ipInt, "172.16.0.0", 12) ||
      inCidr4(ipInt, "192.0.0.0", 24) ||
      inCidr4(ipInt, "192.0.2.0", 24) ||
      inCidr4(ipInt, "192.168.0.0", 16) ||
      inCidr4(ipInt, "198.18.0.0", 15) ||
      inCidr4(ipInt, "198.51.100.0", 24) ||
      inCidr4(ipInt, "203.0.113.0", 24) ||
      inCidr4(ipInt, "224.0.0.0", 4) ||
      inCidr4(ipInt, "240.0.0.0", 4)
    );
  }

  if (ipVersion === 6) {
    if (ip === "::" || ip === "::1") return true;
    // Check IPv4-mapped IPv6 addresses like ::ffff:127.0.0.1 or ::ffff:7f00:1
    if (ip.startsWith("::ffff:")) {
      const suffix = ip.slice(7);
      if (net.isIP(suffix) === 4) {
        return isPrivateOrReservedIp(suffix);
      }
      const hexMatch = suffix.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
      if (hexMatch) {
        const hi = parseInt(hexMatch[1], 16);
        const lo = parseInt(hexMatch[2], 16);
        const mappedV4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
        return isPrivateOrReservedIp(mappedV4);
      }
    }

    const firstGroupHex = ip.split(":")[0] || "0";
    const firstGroup = parseInt(firstGroupHex, 16);
    if (Number.isNaN(firstGroup)) return true;
    // fc00::/7 (Unique local), fe80::/10 (Link-local), ff00::/8 (Multicast)
    if ((firstGroup & 0xfe00) === 0xfc00) return true;
    if ((firstGroup & 0xffc0) === 0xfe80) return true;
    if ((firstGroup & 0xff00) === 0xff00) return true;
    if (ip.startsWith("100::")) return true;
    return false;
  }

  return false;
}

export function isBlockedHostname(rawHost: string): boolean {
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!host) return true;
  if (BLOCKED_HOSTNAMES.has(host)) return true;
  if (
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".home.arpa")
  ) {
    return true;
  }
  if (net.isIP(host) !== 0) {
    return isPrivateOrReservedIp(host);
  }
  return false;
}

export function assertSafePublicUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ValidationError("Invalid URL format");
  }

  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new ForbiddenHostError(
      `Unsupported URL protocol '${parsed.protocol}'. Only HTTP and HTTPS are allowed.`,
      { protocol: parsed.protocol },
    );
  }

  if (parsed.username || parsed.password) {
    throw new ForbiddenHostError("URLs containing embedded credentials are blocked");
  }

  if (isBlockedHostname(parsed.hostname)) {
    throw new ForbiddenHostError(
      `Access to private, loopback, or metadata host '${parsed.hostname}' is blocked`,
      { host: parsed.hostname },
    );
  }

  return parsed;
}

const defaultDnsLookup: DnsLookupFn = async (hostname) => {
  const records = await dns.promises.lookup(hostname, { all: true, verbatim: true });
  return records;
};

export async function validateOutgoingUrl(
  rawUrl: string,
  options: { checkDns?: boolean; dnsLookup?: DnsLookupFn } = {},
): Promise<URL> {
  const parsed = assertSafePublicUrl(rawUrl);
  const host = parsed.hostname.replace(/^\[|\]$/g, "");

  if (options.checkDns !== false && net.isIP(host) === 0) {
    const lookupFn = options.dnsLookup ?? defaultDnsLookup;
    let addresses: Array<{ address: string; family: number }>;
    try {
      addresses = await lookupFn(host);
    } catch {
      // Allow actual network transport to report DNS resolution failures naturally,
      // or reject in mocked environments unless explicitly checked.
      return parsed;
    }

    for (const record of addresses) {
      if (isPrivateOrReservedIp(record.address)) {
        throw new ForbiddenHostError(
          `Host '${host}' resolves to blocked private or reserved IP address`,
          { host },
        );
      }
    }
  }

  return parsed;
}

const ALLOWED_NON_HTTP_SCHEMES = new Set([
  "livetgtv:",
  "cncverse:",
  "castle:",
  "watchanimeworld:",
]);

const BLOCKED_INPUT_SCHEMES = new Set([
  "file:",
  "ftp:",
  "ftps:",
  "gopher:",
  "javascript:",
  "vbscript:",
  "data:",
  "blob:",
  "ws:",
  "wss:",
  "ldap:",
  "ldaps:",
  "dict:",
  "tftp:",
  "mailto:",
]);

export function validateProviderInputLink(rawLink: string): string {
  const trimmed = rawLink.trim();
  if (!trimmed || trimmed.length > 2048 || /[\r\n\0]/.test(trimmed)) {
    throw new ValidationError("Invalid link or resource identifier");
  }

  // Handle protocol-relative URLs like //127.0.0.1/path before relative paths
  if (trimmed.startsWith("//")) {
    assertSafePublicUrl(`https:${trimmed}`);
    return trimmed;
  }

  // Relative paths or plain content IDs (e.g. "/movie/123", "tt1375666")
  if (trimmed.startsWith("/") || !/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    // Check JSON-encoded link objects (used by providers like vega/autoEmbed)
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === "object") {
          for (const val of Object.values(parsed)) {
            if (typeof val === "string" && /^https?:\/\//i.test(val)) {
              assertSafePublicUrl(val);
            }
          }
        }
      } catch (error) {
        if (error instanceof ForbiddenHostError) throw error;
      }
    }
    return trimmed;
  }

  const schemeMatch = trimmed.match(/^([a-z][a-z0-9+.-]*):/i);
  const scheme = schemeMatch ? `${schemeMatch[1].toLowerCase()}:` : "";

  if (BLOCKED_INPUT_SCHEMES.has(scheme)) {
    throw new ForbiddenHostError(
      `Unsupported URL scheme '${scheme}'. Only HTTP(S) or provider-internal identifiers are allowed.`,
      { protocol: scheme },
    );
  }

  if (ALLOWED_NON_HTTP_SCHEMES.has(scheme)) {
    try {
      const parsed = new URL(trimmed);
      const embeddedUrl = parsed.searchParams.get("url");
      if (embeddedUrl && /^https?:\/\//i.test(embeddedUrl)) {
        assertSafePublicUrl(embeddedUrl);
      }
    } catch (error) {
      if (error instanceof ForbiddenHostError) throw error;
    }
    return trimmed;
  }

  // Colon-separated non-URL identifiers such as "series::toonix:123" or "kitsu:49847:1"
  if (!trimmed.startsWith(`${scheme}//`)) {
    return trimmed;
  }

  if (scheme !== "http:" && scheme !== "https:") {
    throw new ForbiddenHostError(
      `Unsupported URL scheme '${scheme}'. Only HTTP(S) or provider-internal identifiers are allowed.`,
      { protocol: scheme },
    );
  }

  assertSafePublicUrl(trimmed);
  return trimmed;
}
