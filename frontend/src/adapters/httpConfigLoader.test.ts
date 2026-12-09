import { describe, expect, it, vi } from "vitest";
import { DEMO_DASHBOARD_CONFIG } from "../demo/demoConfig";
import { HttpConfigLoader } from "./httpConfigLoader";

function makeJsonResponse(
  body: unknown,
  init: { status?: number; statusText?: string; headers?: Record<string, string> } = {},
): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    statusText: init.statusText ?? "OK",
    headers: {
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
}

describe("HttpConfigLoader", () => {
  it("loads config with Bearer token and cache: no-store and validates via Zod", async () => {
    const fetchSpy = vi.fn(async () => makeJsonResponse(DEMO_DASHBOARD_CONFIG));
    const getAccessToken = vi.fn(async () => "oauth-token-1");

    const loader = new HttpConfigLoader({
      baseUrl: "http://homeassistant.local:8123/",
      getAccessToken,
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });

    const parsed = await loader.loadConfig();

    expect(parsed.dashboard.title).toBe(DEMO_DASHBOARD_CONFIG.dashboard.title);
    expect(parsed.floors).toHaveLength(2);
    expect(getAccessToken).toHaveBeenCalledWith(undefined);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledWith(
      "http://homeassistant.local:8123/api/ha_enhance/config",
      expect.objectContaining({
        method: "GET",
        cache: "no-store",
        headers: expect.objectContaining({
          Authorization: "Bearer oauth-token-1",
          Accept: "application/json",
        }),
      }),
    );
  });

  it("retries GET /api/ha_enhance/config once with forceRefresh=true on 401", async () => {
    let tokenCalls = 0;
    const getAccessToken = vi.fn(async (opts?: { forceRefresh?: boolean }) => {
      tokenCalls += 1;
      if (opts?.forceRefresh) {
        return "refreshed-token-2";
      }
      return "stale-token-1";
    });

    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(
        makeJsonResponse({ error: { code: "unauthorized", message: "Expired token" } }, { status: 401 }),
      )
      .mockResolvedValueOnce(makeJsonResponse(DEMO_DASHBOARD_CONFIG));

    const loader = new HttpConfigLoader({
      baseUrl: "",
      getAccessToken,
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });

    const raw = await loader.loadRawConfig();

    expect(raw).toEqual(DEMO_DASHBOARD_CONFIG);
    expect(tokenCalls).toBe(2);
    expect(getAccessToken).toHaveBeenNthCalledWith(1, undefined);
    expect(getAccessToken).toHaveBeenNthCalledWith(2, { forceRefresh: true });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy.mock.calls[1]?.[1]).toEqual(
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: "Bearer refreshed-token-2",
        }),
      }),
    );
  });

  it("surfaces structured backend error details on non-OK config responses", async () => {
    const fetchSpy = vi.fn(async () =>
      makeJsonResponse(
        {
          error: {
            code: "config_parse_error",
            message: "Invalid YAML syntax",
            detail: "line 4, column 2",
          },
        },
        { status: 422, statusText: "Unprocessable Entity" },
      ),
    );
    const loader = new HttpConfigLoader({
      baseUrl: "",
      getAccessToken: async () => "token-1",
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });

    await expect(loader.loadConfig()).rejects.toThrow(
      /config_parse_error.*Invalid YAML syntax.*line 4, column 2/i,
    );
  });

  it("passes through external http(s)/data/blob URLs without calling sign-paths", async () => {
    const fetchSpy = vi.fn();
    const loader = new HttpConfigLoader({
      baseUrl: "",
      getAccessToken: async () => "token-1",
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });

    await expect(loader.resolveAssetUrl("https://cdn.example.com/a.png")).resolves.toBe(
      "https://cdn.example.com/a.png",
    );
    await expect(loader.resolveAssetUrl("http://192.0.2.10/cam.jpg")).resolves.toBe(
      "http://192.0.2.10/cam.jpg",
    );
    await expect(loader.resolveAssetUrl("data:image/png;base64,AAAA")).resolves.toBe(
      "data:image/png;base64,AAAA",
    );
    await expect(loader.resolveAssetUrl("blob:https://example.test/123")).resolves.toBe(
      "blob:https://example.test/123",
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("coalesces concurrent resolveAssetUrl calls in the same microtask, deduplicates paths, and normalizes leading slashes", async () => {
    const fetchSpy = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { paths: string[]; expires_in: number };
      const signed_paths: Record<string, string> = {};
      for (const p of body.paths) {
        signed_paths[p] = `/api/ha_enhance/assets/${p}?authSig=sig-${p}`;
      }
      return makeJsonResponse({ signed_paths, expires_in: 300 });
    });

    const loader = new HttpConfigLoader({
      baseUrl: "",
      getAccessToken: async () => "token-1",
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });

    const [a1, a2, b1] = await Promise.all([
      loader.resolveAssetUrl("/floors/ground.png"),
      loader.resolveAssetUrl("floors/ground.png"),
      loader.resolveAssetUrl("overlays/lamp.webp"),
    ]);

    expect(a1).toBe("/api/ha_enhance/assets/floors/ground.png?authSig=sig-floors/ground.png");
    expect(a2).toBe(a1);
    expect(b1).toBe("/api/ha_enhance/assets/overlays/lamp.webp?authSig=sig-overlays/lamp.webp");
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const [, init] = fetchSpy.mock.calls[0]!;
    expect(init?.cache).toBe("no-store");
    expect(JSON.parse(String(init?.body))).toEqual({
      paths: ["floors/ground.png", "overlays/lamp.webp"],
      expires_in: 300,
    });
  });

  it("chunks >100 paths into <=100 batches when signing concurrently", async () => {
    const requestedBatches: string[][] = [];
    const fetchSpy = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { paths: string[] };
      requestedBatches.push(body.paths);
      const signed_paths: Record<string, string> = {};
      for (const p of body.paths) {
        signed_paths[p] = `/api/ha_enhance/assets/${p}?authSig=ok`;
      }
      return makeJsonResponse({ signed_paths, expires_in: 300 });
    });

    const loader = new HttpConfigLoader({
      baseUrl: "",
      getAccessToken: async () => "token-1",
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });

    const paths = Array.from({ length: 205 }, (_, idx) => `assets/item-${idx}.png`);
    const resolved = await Promise.all(paths.map((p) => loader.resolveAssetUrl(p)));

    expect(resolved).toHaveLength(205);
    expect(requestedBatches.map((b) => b.length)).toEqual([100, 100, 5]);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it("caches signed URLs before refresh margin and refreshes after approaching expiry", async () => {
    let now = 1_000_000;
    let signVersion = 0;

    const fetchSpy = vi.fn(async (_url: string, init?: RequestInit) => {
      signVersion += 1;
      const body = JSON.parse(String(init?.body)) as { paths: string[] };
      const signed_paths: Record<string, string> = {};
      for (const p of body.paths) {
        signed_paths[p] = `/api/ha_enhance/assets/${p}?authSig=v${signVersion}`;
      }
      return makeJsonResponse({ signed_paths, expires_in: 300 });
    });

    const loader = new HttpConfigLoader({
      baseUrl: "",
      getAccessToken: async () => "token-1",
      fetchImpl: fetchSpy as unknown as typeof fetch,
      nowMs: () => now,
      refreshMarginMs: 30_000,
    });

    const first = await loader.resolveAssetUrl("floors/main.png");
    expect(first).toContain("authSig=v1");
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // 250s later -> 50s remaining (> 30s margin) -> cache hit
    now += 250_000;
    const second = await loader.resolveAssetUrl("floors/main.png");
    expect(second).toBe(first);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // 25s later -> 25s remaining (<= 30s margin) -> refresh
    now += 25_000;
    const third = await loader.resolveAssetUrl("floors/main.png");
    expect(third).toContain("authSig=v2");
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("retries sign-paths once on 401 with forceRefresh=true and rejects when a signed path is missing", async () => {
    const getAccessToken = vi
      .fn()
      .mockResolvedValueOnce("stale-token")
      .mockResolvedValueOnce("fresh-token");

    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(
        makeJsonResponse({ error: { code: "unauthorized", message: "Expired" } }, { status: 401 }),
      )
      .mockResolvedValueOnce(
        makeJsonResponse({
          signed_paths: {
            "floors/ok.png": "/api/ha_enhance/assets/floors/ok.png?authSig=fresh",
          },
          expires_in: 300,
        }),
      );

    const loader = new HttpConfigLoader({
      baseUrl: "http://homeassistant.local:8123",
      getAccessToken,
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });

    const okPromise = loader.resolveAssetUrl("floors/ok.png");
    const missingPromise = loader.resolveAssetUrl("floors/missing.png");

    await expect(okPromise).resolves.toBe(
      "http://homeassistant.local:8123/api/ha_enhance/assets/floors/ok.png?authSig=fresh",
    );
    await expect(missingPromise).rejects.toThrow(/missing|signed/i);
    expect(getAccessToken).toHaveBeenNthCalledWith(2, { forceRefresh: true });
  });

  it("computes getRefreshIntervalMs inside refreshMarginMs, tracks shorter observed server TTLs, and supports invalidateAssetCache", async () => {
    let signVersion = 0;
    let serverExpiresIn = 300;
    const fetchSpy = vi.fn(async (_url: string, init?: RequestInit) => {
      signVersion += 1;
      const body = JSON.parse(String(init?.body)) as { paths: string[] };
      const signed_paths: Record<string, string> = {};
      for (const p of body.paths) {
        signed_paths[p] = `/api/ha_enhance/assets/${p}?authSig=v${signVersion}`;
      }
      return makeJsonResponse({ signed_paths, expires_in: serverExpiresIn });
    });

    const loader = new HttpConfigLoader({
      baseUrl: "",
      getAccessToken: async () => "token-1",
      fetchImpl: fetchSpy as unknown as typeof fetch,
      expiresInSeconds: 300,
    });

    // Default 300s TTL & 30s margin -> 285_000ms (inside 30s margin before 300s expiry)
    expect(loader.getRefreshIntervalMs()).toBe(285_000);

    const url1 = await loader.resolveAssetUrl("/floors/main.png");
    expect(url1).toContain("authSig=v1");

    // Invalidate single normalized path -> forces re-sign for that path
    loader.invalidateAssetCache("/floors/main.png");
    serverExpiresIn = 60;
    const url2 = await loader.resolveAssetUrl("floors/main.png");
    expect(url2).toContain("authSig=v2");
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    // Shorter server TTL (60s) lowers getRefreshIntervalMs() to 60_000 - 15_000 = 45_000ms
    expect(loader.getRefreshIntervalMs()).toBe(45_000);

    // Invalidate all entries -> next resolveAssetUrl re-signs
    loader.invalidateAssetCache();
    const url3 = await loader.resolveAssetUrl("floors/main.png");
    expect(url3).toContain("authSig=v3");
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });
});
