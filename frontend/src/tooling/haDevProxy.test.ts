import { describe, expect, it } from "vitest";
import { buildHaDevProxy } from "./haDevProxy";

describe("buildHaDevProxy", () => {
  it("returns undefined for missing, blank, invalid, or non-http(s) URLs", () => {
    expect(buildHaDevProxy(undefined)).toBeUndefined();
    expect(buildHaDevProxy("")).toBeUndefined();
    expect(buildHaDevProxy("   \t  ")).toBeUndefined();
    expect(buildHaDevProxy("not-a-url")).toBeUndefined();
    expect(buildHaDevProxy("ws://homeassistant.local:8123")).toBeUndefined();
    expect(buildHaDevProxy("ftp://192.0.2.10:21")).toBeUndefined();
  });

  it("builds WS and HTTP proxy entries for port 8123 and strips trailing slash", () => {
    expect(buildHaDevProxy("  http://homeassistant.local:8123/  ")).toEqual({
      "/api/websocket": {
        target: "http://homeassistant.local:8123",
        ws: true,
        changeOrigin: true,
      },
      "/api": {
        target: "http://homeassistant.local:8123",
        changeOrigin: true,
      },
      "/local": {
        target: "http://homeassistant.local:8123",
        changeOrigin: true,
      },
    });
  });

  it("supports port 80 and https URLs", () => {
    expect(buildHaDevProxy("http://192.0.2.25:80/")).toEqual({
      "/api/websocket": {
        target: "http://192.0.2.25",
        ws: true,
        changeOrigin: true,
      },
      "/api": {
        target: "http://192.0.2.25",
        changeOrigin: true,
      },
      "/local": {
        target: "http://192.0.2.25",
        changeOrigin: true,
      },
    });

    expect(buildHaDevProxy("https://198.51.100.42:8443")).toEqual({
      "/api/websocket": {
        target: "https://198.51.100.42:8443",
        ws: true,
        changeOrigin: true,
      },
      "/api": {
        target: "https://198.51.100.42:8443",
        changeOrigin: true,
      },
      "/local": {
        target: "https://198.51.100.42:8443",
        changeOrigin: true,
      },
    });
  });
});
