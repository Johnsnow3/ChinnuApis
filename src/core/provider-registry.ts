import { ProviderDisabledError, ProviderNotFoundError } from "./errors";
import { LoadedProvider, ProviderCapabilities, ProviderModuleName, loadProvidersFromDisk } from "./provider-loader";

export type ProviderHealthState =
  | "untested"
  | "operational"
  | "degraded"
  | "unsupported"
  | "disabled";

export interface ProviderRuntimeStatus {
  status: ProviderHealthState;
  lastTestedAt: string | null;
  lastOperation: string | null;
  lastLatencyMs: number | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
}

export interface ProviderSummary {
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
  status: ProviderHealthState;
  lastTestedAt: string | null;
  limitations: string[];
}

export interface ListProvidersFilter {
  enabled?: boolean;
  category?: string;
  includeAdult?: boolean;
  capability?: keyof ProviderCapabilities;
}

export class ProviderRegistry {
  private readonly providers = new Map<string, LoadedProvider>();
  private readonly lowerIndex = new Map<string, string>();
  private readonly statuses = new Map<string, ProviderRuntimeStatus>();

  constructor(rootDir: string) {
    this.reload(rootDir);
  }

  reload(rootDir: string): void {
    const items = loadProvidersFromDisk(rootDir);
    this.providers.clear();
    this.lowerIndex.clear();
    this.statuses.clear();

    for (const provider of items) {
      this.providers.set(provider.id, provider);
      this.lowerIndex.set(provider.id.toLowerCase(), provider.id);

      const initialStatus: ProviderHealthState = !provider.enabled
        ? "disabled"
        : "untested";

      this.statuses.set(provider.id, {
        status: initialStatus,
        lastTestedAt: null,
        lastOperation: null,
        lastLatencyMs: null,
        lastErrorCode: null,
        lastErrorMessage: null,
      });
    }
  }

  get(providerId: string): LoadedProvider {
    const canonical = this.lowerIndex.get(providerId.trim().toLowerCase());
    const provider = canonical ? this.providers.get(canonical) : undefined;
    if (!provider) {
      throw new ProviderNotFoundError(providerId);
    }
    return provider;
  }

  requireEnabled(providerId: string): LoadedProvider {
    const provider = this.get(providerId);
    if (!provider.enabled) {
      throw new ProviderDisabledError(provider.id);
    }
    return provider;
  }

  list(filter: ListProvidersFilter = {}): ProviderSummary[] {
    const result: ProviderSummary[] = [];
    for (const provider of this.providers.values()) {
      if (filter.enabled !== undefined && provider.enabled !== filter.enabled) {
        continue;
      }
      if (
        filter.category &&
        provider.category.toLowerCase() !== filter.category.toLowerCase()
      ) {
        continue;
      }
      if (filter.includeAdult === false && provider.adult) {
        continue;
      }
      if (filter.capability && !provider.capabilities[filter.capability]) {
        continue;
      }
      const runtime = this.statuses.get(provider.id)!;
      result.push({
        id: provider.id,
        name: provider.name,
        version: provider.version,
        category: provider.category,
        enabled: provider.enabled,
        adult: provider.adult,
        icon: provider.icon,
        hasSettings: provider.hasSettings,
        modules: provider.modules,
        capabilities: provider.capabilities,
        status: runtime.status,
        lastTestedAt: runtime.lastTestedAt,
        limitations: provider.limitations,
      });
    }
    return result;
  }

  getDetails(providerId: string): ProviderSummary {
    const provider = this.get(providerId);
    const runtime = this.statuses.get(provider.id)!;
    return {
      id: provider.id,
      name: provider.name,
      version: provider.version,
      category: provider.category,
      enabled: provider.enabled,
      adult: provider.adult,
      icon: provider.icon,
      hasSettings: provider.hasSettings,
      modules: provider.modules,
      capabilities: provider.capabilities,
      status: runtime.status,
      lastTestedAt: runtime.lastTestedAt,
      limitations: provider.limitations,
    };
  }

  getStatus(providerId: string) {
    const provider = this.get(providerId);
    const runtime = this.statuses.get(provider.id)!;
    return {
      id: provider.id,
      name: provider.name,
      version: provider.version,
      enabled: provider.enabled,
      modules: provider.modules,
      capabilities: provider.capabilities,
      limitations: provider.limitations,
      ...runtime,
    };
  }

  recordExecution(
    providerId: string,
    outcome: {
      operation: string;
      latencyMs: number;
      status: ProviderHealthState;
      errorCode?: string | null;
      errorMessage?: string | null;
    },
  ): void {
    const canonical = this.lowerIndex.get(providerId.toLowerCase());
    if (!canonical) return;
    const provider = this.providers.get(canonical);
    const effectiveStatus =
      provider && !provider.enabled ? "disabled" : outcome.status;
    this.statuses.set(canonical, {
      status: effectiveStatus,
      lastTestedAt: new Date().toISOString(),
      lastOperation: outcome.operation,
      lastLatencyMs: outcome.latencyMs,
      lastErrorCode: outcome.errorCode ?? null,
      lastErrorMessage: outcome.errorMessage ?? null,
    });
  }

  counts() {
    let enabled = 0;
    let disabled = 0;
    let built = 0;
    let operational = 0;
    let unsupported = 0;
    let degraded = 0;
    for (const provider of this.providers.values()) {
      if (provider.enabled) enabled++;
      else disabled++;
      if (provider.modules.length > 0) built++;
      const status = this.statuses.get(provider.id)?.status;
      if (status === "operational") operational++;
      else if (status === "unsupported") unsupported++;
      else if (status === "degraded") degraded++;
    }
    return {
      total: this.providers.size,
      enabled,
      disabled,
      built,
      operational,
      unsupported,
      degraded,
    };
  }
}
