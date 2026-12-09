import type { ConfigLoader } from "../contracts";
import { DashboardConfigSchema, type DashboardConfig } from "../schema/dashboardConfig";

const EXTERNAL_PROTOCOL_RE = /^(?:https?:|data:|blob:)/i;
const DEFAULT_SIGNED_URL_TTL_SECONDS = 300;
const MIN_SIGNED_URL_TTL_SECONDS = 1;
const MAX_SIGNED_URL_TTL_SECONDS = 3600;
const MAX_SIGN_PATHS_BATCH = 100;
const DEFAULT_REFRESH_MARGIN_MS = 30_000;

export interface HttpConfigLoaderOptions {
  baseUrl?: string;
  getAccessToken: (options?: { forceRefresh?: boolean }) => Promise<string>;
  fetchImpl?: typeof fetch;
  expiresInSeconds?: number;
  refreshMarginMs?: number;
  nowMs?: () => number;
}

interface CachedSignedUrl {
  url: string;
  expiresAtMs: number;
}

interface PendingPathEntry {
  promise: Promise<string>;
  resolve: (url: string) => void;
  reject: (err: unknown) => void;
}

interface BackendErrorPayload {
  error?: {
    code?: unknown;
    message?: unknown;
    detail?: unknown;
  };
}

function normalizeBaseUrl(rawBaseUrl: string | undefined): string {
  return (rawBaseUrl ?? "").trim().replace(/\/+$/, "");
}

function normalizeExpiresInSeconds(value: number | undefined): number {
  if (value === undefined) {
    return DEFAULT_SIGNED_URL_TTL_SECONDS;
  }
  if (!Number.isInteger(value) || value < MIN_SIGNED_URL_TTL_SECONDS || value > MAX_SIGNED_URL_TTL_SECONDS) {
    throw new Error(
      `expiresInSeconds must be an integer between ${MIN_SIGNED_URL_TTL_SECONDS} and ${MAX_SIGNED_URL_TTL_SECONDS}`,
    );
  }
  return value;
}

async function extractBackendErrorMessage(response: Response, fallbackPrefix: string): Promise<string> {
  const statusDesc = `${response.status}${response.statusText ? ` ${response.statusText}` : ""}`;
  try {
    const rawText = await response.text();
    if (!rawText) {
      return `${fallbackPrefix} (${statusDesc})`;
    }
    const parsed = JSON.parse(rawText) as BackendErrorPayload;
    const errObj = parsed?.error;
    if (errObj && typeof errObj === "object") {
      const parts: string[] = [];
      if (typeof errObj.code === "string" && errObj.code.trim()) {
        parts.push(errObj.code.trim());
      }
      if (typeof errObj.message === "string" && errObj.message.trim()) {
        parts.push(errObj.message.trim());
      }
      if (typeof errObj.detail === "string" && errObj.detail.trim()) {
        parts.push(errObj.detail.trim());
      }
      if (parts.length > 0) {
        return `${fallbackPrefix} (${statusDesc}): ${parts.join(" - ")}`;
      }
    }
    return `${fallbackPrefix} (${statusDesc}): ${rawText}`;
  } catch {
    return `${fallbackPrefix} (${statusDesc})`;
  }
}

/**
 * ConfigLoader backed by Home Assistant custom_components/ha_enhance HTTP endpoints.
 */
export class HttpConfigLoader implements ConfigLoader {
  private readonly baseUrl: string;
  private readonly getAccessToken: (options?: { forceRefresh?: boolean }) => Promise<string>;
  private readonly fetchImpl: typeof fetch;
  private readonly expiresInSeconds: number;
  private readonly refreshMarginMs: number;
  private readonly nowMs: () => number;
  private observedMinTtlMs: number;

  private readonly cache = new Map<string, CachedSignedUrl>();
  private readonly inFlight = new Map<string, PendingPathEntry>();
  private queuedPaths: string[] = [];
  private flushScheduled = false;

  constructor(options: HttpConfigLoaderOptions) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl);
    this.getAccessToken = options.getAccessToken;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.expiresInSeconds = normalizeExpiresInSeconds(options.expiresInSeconds);
    const ttlMs = this.expiresInSeconds * 1000;
    this.observedMinTtlMs = ttlMs;
    this.refreshMarginMs =
      options.refreshMarginMs ?? Math.min(DEFAULT_REFRESH_MARGIN_MS, Math.floor(ttlMs * 0.2));
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  getRefreshIntervalMs(): number {
    const effectiveTtlMs = Math.min(this.expiresInSeconds * 1000, this.observedMinTtlMs);
    const marginOffsetMs = Math.max(1_000, Math.floor(this.refreshMarginMs / 2));
    return Math.max(1_000, effectiveTtlMs - marginOffsetMs);
  }

  invalidateAssetCache(relativePath?: string): void {
    if (relativePath === undefined) {
      this.cache.clear();
      return;
    }
    if (EXTERNAL_PROTOCOL_RE.test(relativePath)) {
      return;
    }
    const cleanPath = relativePath.replace(/^\/+/, "");
    if (cleanPath) {
      this.cache.delete(cleanPath);
    }
  }

  async loadRawConfig(): Promise<unknown> {
    const response = await this.fetchWithAuthRetry(`${this.baseUrl}/api/ha_enhance/config`, {
      method: "GET",
      cache: "no-store",
      headers: {
        Accept: "application/json",
      },
    });

    if (!response.ok) {
      throw new Error(
        await extractBackendErrorMessage(response, "Failed to load dashboard configuration"),
      );
    }

    return response.json() as Promise<unknown>;
  }

  async loadConfig(): Promise<DashboardConfig> {
    const raw = await this.loadRawConfig();
    return DashboardConfigSchema.parse(raw);
  }

  async resolveAssetUrl(relativePath: string): Promise<string> {
    if (EXTERNAL_PROTOCOL_RE.test(relativePath)) {
      return relativePath;
    }

    const cleanPath = relativePath.replace(/^\/+/, "");
    if (!cleanPath) {
      throw new Error("Asset path must not be empty");
    }

    const cached = this.cache.get(cleanPath);
    if (cached && cached.expiresAtMs - this.nowMs() > this.refreshMarginMs) {
      return cached.url;
    }

    const existingInFlight = this.inFlight.get(cleanPath);
    if (existingInFlight) {
      return existingInFlight.promise;
    }

    let resolveFn!: (url: string) => void;
    let rejectFn!: (err: unknown) => void;
    const promise = new Promise<string>((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });

    this.inFlight.set(cleanPath, {
      promise,
      resolve: resolveFn,
      reject: rejectFn,
    });
    this.queuedPaths.push(cleanPath);

    if (!this.flushScheduled) {
      this.flushScheduled = true;
      queueMicrotask(() => {
        void this.flushQueuedPaths();
      });
    }

    return promise;
  }

  private async fetchWithAuthRetry(
    url: string,
    init: Omit<RequestInit, "headers"> & { headers?: Record<string, string> },
  ): Promise<Response> {
    const makeHeaders = (token: string): Record<string, string> => ({
      ...(init.headers ?? {}),
      Authorization: `Bearer ${token}`,
    });

    const token = await this.getAccessToken(undefined);
    const firstResponse = await this.fetchImpl(url, {
      ...init,
      headers: makeHeaders(token),
    });

    if (firstResponse.status !== 401) {
      return firstResponse;
    }

    const refreshedToken = await this.getAccessToken({ forceRefresh: true });
    return this.fetchImpl(url, {
      ...init,
      headers: makeHeaders(refreshedToken),
    });
  }

  private async flushQueuedPaths(): Promise<void> {
    this.flushScheduled = false;
    const batch = this.queuedPaths;
    this.queuedPaths = [];

    if (batch.length === 0) {
      return;
    }

    const uniquePaths = Array.from(new Set(batch));
    const chunks: string[][] = [];
    for (let i = 0; i < uniquePaths.length; i += MAX_SIGN_PATHS_BATCH) {
      chunks.push(uniquePaths.slice(i, i + MAX_SIGN_PATHS_BATCH));
    }

    await Promise.all(chunks.map((chunk) => this.signChunk(chunk)));
  }

  private async signChunk(paths: string[]): Promise<void> {
    try {
      const response = await this.fetchWithAuthRetry(`${this.baseUrl}/api/ha_enhance/sign-paths`, {
        method: "POST",
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          paths,
          expires_in: this.expiresInSeconds,
        }),
      });

      if (!response.ok) {
        const errorMessage = await extractBackendErrorMessage(
          response,
          "Failed to sign dashboard asset paths",
        );
        throw new Error(errorMessage);
      }

      const payload = (await response.json()) as {
        signed_paths?: Record<string, unknown>;
        expires_in?: unknown;
      };
      const signedMap = payload?.signed_paths;
      if (!signedMap || typeof signedMap !== "object") {
        throw new Error("sign-paths response did not include a valid signed_paths map");
      }

      const ttlSeconds =
        typeof payload.expires_in === "number" &&
        Number.isFinite(payload.expires_in) &&
        payload.expires_in > 0
          ? payload.expires_in
          : this.expiresInSeconds;
      const ttlMs = ttlSeconds * 1000;
      if (ttlMs < this.observedMinTtlMs) {
        this.observedMinTtlMs = ttlMs;
      }
      const expiresAtMs = this.nowMs() + ttlMs;

      for (const relPath of paths) {
        const entry = this.inFlight.get(relPath);
        this.inFlight.delete(relPath);
        const signedValue = signedMap[relPath];
        if (typeof signedValue !== "string" || signedValue.trim().length === 0) {
          entry?.reject(new Error(`Missing signed URL for asset path "${relPath}"`));
          continue;
        }
        const trimmedSigned = signedValue.trim();
        const finalUrl =
          this.baseUrl && trimmedSigned.startsWith("/")
            ? `${this.baseUrl}${trimmedSigned}`
            : trimmedSigned;
        this.cache.set(relPath, {
          url: finalUrl,
          expiresAtMs,
        });
        entry?.resolve(finalUrl);
      }
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      for (const relPath of paths) {
        const entry = this.inFlight.get(relPath);
        this.inFlight.delete(relPath);
        entry?.reject(error);
      }
    }
  }
}
