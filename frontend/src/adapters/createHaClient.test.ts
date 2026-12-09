import { describe, expect, it, vi } from "vitest";
import { DemoConfigLoader } from "../demo/demoConfigLoader";
import { createAppHaClient, resolveHaClientConfig } from "./createHaClient";
import { FakeHaClient } from "./fakeHaClient";
import { LiveHaClient, type LiveHaConnection, type LiveHaTransport } from "./liveHaClient";

function makeFakeLiveTransport() {
  const authSpy = vi.fn((hassUrl: string, token: string) => ({ hassUrl, token }));
  const fakeConn: LiveHaConnection = {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    close: () => undefined,
    sendMessagePromise: async () => {
      throw new Error("not used");
    },
  };
  const transport: LiveHaTransport<{ hassUrl: string; token: string }, LiveHaConnection> = {
    createLongLivedTokenAuth: authSpy,
    createConnection: async () => fakeConn,
    subscribeEntities: () => () => undefined,
    callService: async () => undefined,
  };
  return { transport, authSpy };
}

describe("resolveHaClientConfig", () => {
  it("resolves unset or demo mode to demo config", () => {
    expect(resolveHaClientConfig({})).toEqual({ mode: "demo" });
    expect(resolveHaClientConfig({ VITE_HA_MODE: "  " })).toEqual({ mode: "demo" });
    expect(resolveHaClientConfig({ VITE_HA_MODE: "demo" })).toEqual({ mode: "demo" });
    expect(resolveHaClientConfig({ VITE_HA_MODE: "DEMO" })).toEqual({ mode: "demo" });
  });

  it("rejects unknown VITE_HA_MODE values", () => {
    expect(() => resolveHaClientConfig({ VITE_HA_MODE: "production" })).toThrow(
      /VITE_HA_MODE/i,
    );
  });

  it("rejects live mode outside Vite dev mode", () => {
    expect(() =>
      resolveHaClientConfig(
        {
          DEV: false,
          VITE_HA_MODE: "live",
          VITE_HA_URL: "http://homeassistant.local:8123",
          VITE_HA_TOKEN: "valid-dev-token",
        },
        "http://localhost:5173",
      ),
    ).toThrow(/dev/i);
  });

  it("rejects empty or placeholder tokens in live mode", () => {
    expect(() =>
      resolveHaClientConfig(
        {
          DEV: true,
          VITE_HA_MODE: "live",
          VITE_HA_URL: "http://homeassistant.local:8123",
          VITE_HA_TOKEN: "",
        },
        "http://localhost:5173",
      ),
    ).toThrow(/VITE_HA_TOKEN/i);

    expect(() =>
      resolveHaClientConfig(
        {
          DEV: true,
          VITE_HA_MODE: "live",
          VITE_HA_URL: "http://homeassistant.local:8123",
          VITE_HA_TOKEN: "replace-with-long-lived-access-token",
        },
        "http://localhost:5173",
      ),
    ).toThrow(/VITE_HA_TOKEN/i);
  });

  it("uses runtimeOrigin when dev proxy is enabled by default and validates VITE_HA_URL", () => {
    expect(
      resolveHaClientConfig(
        {
          DEV: true,
          VITE_HA_MODE: "live",
          VITE_HA_URL: "http://homeassistant.local:8123/",
          VITE_HA_TOKEN: "dev-long-lived-token",
        },
        "http://localhost:5173/",
      ),
    ).toEqual({
      mode: "live",
      hassUrl: "http://localhost:5173",
      token: "dev-long-lived-token",
      viaDevProxy: true,
    });

    expect(() =>
      resolveHaClientConfig(
        {
          DEV: true,
          VITE_HA_MODE: "live",
          VITE_HA_URL: "not-a-valid-url",
          VITE_HA_TOKEN: "dev-long-lived-token",
        },
        "http://localhost:5173",
      ),
    ).toThrow(/VITE_HA_URL/i);
  });

  it("allows oauth mode in both production (DEV: false) and dev without reading VITE_HA_TOKEN or VITE_HA_URL", () => {
    expect(
      resolveHaClientConfig(
        {
          DEV: false,
          VITE_HA_MODE: "oauth",
          VITE_HA_TOKEN: "",
          VITE_HA_URL: "",
        },
        "https://ha.example.com/",
      ),
    ).toEqual({
      mode: "oauth",
      hassUrl: "https://ha.example.com",
    });

    expect(
      resolveHaClientConfig(
        {
          DEV: true,
          VITE_HA_MODE: "OAUTH",
        },
        "http://192.0.2.10:8123",
      ),
    ).toEqual({
      mode: "oauth",
      hassUrl: "http://192.0.2.10:8123",
    });

    expect(() =>
      resolveHaClientConfig(
        {
          DEV: false,
          VITE_HA_MODE: "oauth",
        },
        "ftp://invalid.example.com",
      ),
    ).toThrow(/http/i);
  });

  it("uses direct VITE_HA_URL when VITE_HA_DEV_PROXY is false", () => {
    expect(
      resolveHaClientConfig(
        {
          DEV: true,
          VITE_HA_MODE: "live",
          VITE_HA_URL: "http://192.0.2.15:8123/",
          VITE_HA_TOKEN: "dev-long-lived-token",
          VITE_HA_DEV_PROXY: "false",
        },
        "http://localhost:5173",
      ),
    ).toEqual({
      mode: "live",
      hassUrl: "http://192.0.2.15:8123",
      token: "dev-long-lived-token",
      viaDevProxy: false,
    });
  });
});

describe("createAppHaClient", () => {
  it("returns FakeHaClient in demo mode", () => {
    const client = createAppHaClient({
      env: { VITE_HA_MODE: "demo" },
      configLoader: new DemoConfigLoader("/"),
      runtimeOrigin: "http://localhost:5173",
    });
    expect(client).toBeInstanceOf(FakeHaClient);
  });

  it("returns LiveHaClient in live dev mode configured with proxy or direct URL", async () => {
    const { transport, authSpy } = makeFakeLiveTransport();
    const client = createAppHaClient({
      env: {
        DEV: true,
        VITE_HA_MODE: "live",
        VITE_HA_URL: "http://homeassistant.local:8123",
        VITE_HA_TOKEN: "dev-long-lived-token",
      },
      configLoader: new DemoConfigLoader("/"),
      runtimeOrigin: "http://localhost:5173",
      liveTransport: transport,
    });

    expect(client).toBeInstanceOf(LiveHaClient);
    await client.connect();
    expect(authSpy).toHaveBeenCalledWith("http://localhost:5173", "dev-long-lived-token");
    await client.disconnect();
  });

  it("returns LiveHaClient in oauth mode configured with runtimeOrigin and getAuth", async () => {
    const fakeConn: LiveHaConnection = {
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      close: () => undefined,
      sendMessagePromise: async () => {
        throw new Error("not used");
      },
    };
    const getAuthSpy = vi.fn(async () => ({
      accessToken: "oauth-token",
      expired: false,
      refreshAccessToken: async () => undefined,
    }));
    const createLlatSpy = vi.fn();

    const client = createAppHaClient({
      env: {
        DEV: false,
        VITE_HA_MODE: "oauth",
      },
      runtimeOrigin: "https://ha.example.com:8123/",
      liveTransport: {
        createLongLivedTokenAuth: createLlatSpy,
        getAuth: getAuthSpy,
        createConnection: async () => fakeConn,
        subscribeEntities: () => () => undefined,
        callService: async () => undefined,
      },
    });

    expect(client).toBeInstanceOf(LiveHaClient);
    await client.connect();
    expect(createLlatSpy).not.toHaveBeenCalled();
    expect(getAuthSpy).toHaveBeenCalledWith(
      expect.objectContaining({ hassUrl: "https://ha.example.com:8123" }),
    );
    await client.disconnect();
  });
});
