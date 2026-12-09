import { afterEach, describe, expect, it, vi } from "vitest";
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
});
