import { afterEach, describe, expect, it, vi } from "vitest";
import { HttpConfigLoader } from "../adapters/httpConfigLoader";
import type { ConfigLoader } from "../contracts";
import { DEMO_DASHBOARD_CONFIG } from "../demo/demoConfig";
import { createDemoHaClient } from "../demo/demoConfigLoader";
import { createDashboardStore } from "./createDashboardStore";

describe("createDashboardStore signed asset URL refresh", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("refreshes asset URLs on periodic pre-expiry timer and visibilitychange === 'visible', and cleans up timers/listeners", async () => {
    vi.useFakeTimers();

    let version = 0;
    const resolveAssetUrl = vi.fn(async (relPath: string) => {
      return `/api/ha_enhance/assets/${relPath}?authSig=v${version}`;
    });
    const configLoader: ConfigLoader = {
      async loadConfig() {
        return DEMO_DASHBOARD_CONFIG;
      },
      resolveAssetUrl,
    };
    const haClient = createDemoHaClient();

    const store = createDashboardStore(haClient, configLoader, {
      assetRefreshIntervalMs: 1000,
    });

    const cleanup = await store.getState().initialize();
    const baseImagePath = DEMO_DASHBOARD_CONFIG.floors[0]!.v2d.baseImage;
    expect(store.getState().assetUrls[baseImagePath]).toContain("authSig=v0");

    // Advance timer -> triggers pre-expiry refresh
    version = 1;
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.getState().assetUrls[baseImagePath]).toContain("authSig=v1");

    // visibilitychange to hidden should NOT refresh; returning to visible SHOULD refresh
    version = 2;
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });
    document.dispatchEvent(new Event("visibilitychange"));
    await Promise.resolve();
    expect(store.getState().assetUrls[baseImagePath]).toContain("authSig=v1");

    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => {
      expect(store.getState().assetUrls[baseImagePath]).toContain("authSig=v2");
    });

    // Cleanup stops timer and removes visibilitychange listener
    cleanup();
    const callsAfterCleanup = resolveAssetUrl.mock.calls.length;

    version = 3;
    await vi.advanceTimersByTimeAsync(5000);
    document.dispatchEvent(new Event("visibilitychange"));
    await Promise.resolve();

    expect(resolveAssetUrl.mock.calls.length).toBe(callsAfterCleanup);
    expect(store.getState().assetUrls[baseImagePath]).toContain("authSig=v2");
  });

  it("coalesces concurrent refreshAssetUrls calls and preserves assetUrls object reference when URLs are unchanged", async () => {
    const configLoader: ConfigLoader = {
      async loadConfig() {
        return DEMO_DASHBOARD_CONFIG;
      },
      resolveAssetUrl: vi.fn((relPath: string) => `/${relPath}`),
    };
    const haClient = createDemoHaClient();
    const store = createDashboardStore(haClient, configLoader, {
      assetRefreshIntervalMs: 0,
    });

    const cleanup = await store.getState().initialize();
    const initialAssetUrlsRef = store.getState().assetUrls;

    await Promise.all([store.getState().refreshAssetUrls(), store.getState().refreshAssetUrls()]);

    expect(store.getState().assetUrls).toBe(initialAssetUrlsRef);
    cleanup();
  });

  it("re-signs asset URLs via real HttpConfigLoader periodic refresh BEFORE 300s TTL expiry", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-09T12:00:00Z"));

    let signCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/ha_enhance/config")) {
        return new Response(JSON.stringify(DEMO_DASHBOARD_CONFIG), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/api/ha_enhance/sign-paths")) {
        signCalls += 1;
        const body = JSON.parse(String(init?.body)) as { paths: string[] };
        const signed_paths: Record<string, string> = {};
        for (const p of body.paths) {
          signed_paths[p] = `/api/ha_enhance/assets/${p}?authSig=sig-${signCalls}`;
        }
        return new Response(JSON.stringify({ signed_paths, expires_in: 300 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    const loader = new HttpConfigLoader({
      baseUrl: "",
      getAccessToken: async () => "oauth-token",
      fetchImpl: fetchMock as unknown as typeof fetch,
      expiresInSeconds: 300,
    });
    const haClient = createDemoHaClient();
    const store = createDashboardStore(haClient, loader);

    const cleanup = await store.getState().initialize();
    const baseImagePath = DEMO_DASHBOARD_CONFIG.floors[0]!.v2d.baseImage;

    expect(signCalls).toBe(1);
    expect(store.getState().assetUrls[baseImagePath]).toContain("?authSig=sig-1");

    // Advance from 0 to 285_000ms (still before 300_000ms TTL expiry)
    await vi.advanceTimersByTimeAsync(285_000);

    expect(signCalls).toBe(2);
    expect(store.getState().assetUrls[baseImagePath]).toContain("?authSig=sig-2");

    cleanup();
  });

  it("invalidates asset cache when refreshAssetUrls({ force: true }) is called", async () => {
    const invalidateAssetCache = vi.fn();
    let version = 1;
    const configLoader: ConfigLoader = {
      async loadConfig() {
        return DEMO_DASHBOARD_CONFIG;
      },
      resolveAssetUrl: vi.fn(async (relPath: string) => `/api/ha_enhance/assets/${relPath}?authSig=v${version}`),
      invalidateAssetCache,
    };
    const haClient = createDemoHaClient();
    const store = createDashboardStore(haClient, configLoader, {
      assetRefreshIntervalMs: 0,
    });

    const cleanup = await store.getState().initialize();
    version = 2;
    await store.getState().refreshAssetUrls({ force: true });

    expect(invalidateAssetCache).toHaveBeenCalledTimes(1);
    const baseImagePath = DEMO_DASHBOARD_CONFIG.floors[0]!.v2d.baseImage;
    expect(store.getState().assetUrls[baseImagePath]).toContain("authSig=v2");
    cleanup();
  });
});
