import type { ConfigLoader, HaClientAdapter } from "../contracts";
import { DemoConfigLoader, createDemoHaClient } from "../demo/demoConfigLoader";
import { LiveHaClient, type LiveHaTransport } from "./liveHaClient";

export const PLACEHOLDER_HA_TOKEN = "replace-with-long-lived-access-token";

export interface HaClientEnv {
  DEV?: boolean;
  VITE_HA_MODE?: string;
  VITE_HA_URL?: string;
  VITE_HA_TOKEN?: string;
  VITE_HA_DEV_PROXY?: string;
  VITE_EXTERNAL_CONFIG_URL?: string;
}

export type ResolvedHaClientConfig =
  | { mode: "demo" }
  | { mode: "live"; hassUrl: string; token: string; viaDevProxy: boolean };

export interface CreateAppHaClientOptions<
  TAuth = never,
  TConn extends import("./liveHaClient").LiveHaConnection = import("./liveHaClient").LiveHaConnection,
> {
  env: HaClientEnv;
  configLoader?: DemoConfigLoader | ConfigLoader;
  runtimeOrigin?: string;
  liveTransport?: LiveHaTransport<TAuth, TConn>;
}

function normalizeHttpOrigin(rawUrl: string | undefined, fieldName: string): string {
  const trimmed = rawUrl?.trim();
  if (!trimmed) {
    throw new Error(`${fieldName} must be set to a valid http(s) URL when VITE_HA_MODE=live`);
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`${fieldName} is not a valid URL: "${trimmed}"`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${fieldName} must use http: or https: protocol`);
  }

  return parsed.origin.replace(/\/+$/, "");
}

/**
 * Resolve runtime HA client mode and connection settings from Vite environment variables.
 */
export function resolveHaClientConfig(
  env: HaClientEnv,
  runtimeOrigin?: string,
): ResolvedHaClientConfig {
  const rawMode = env.VITE_HA_MODE?.trim().toLowerCase() ?? "";
  if (rawMode === "" || rawMode === "demo") {
    return { mode: "demo" };
  }

  if (rawMode !== "live") {
    throw new Error(
      `Unsupported VITE_HA_MODE "${env.VITE_HA_MODE}". Expected "demo" or "live".`,
    );
  }

  if (env.DEV !== true) {
    throw new Error(
      "VITE_HA_MODE=live with a long-lived access token is only permitted in Vite dev mode",
    );
  }

  const token = env.VITE_HA_TOKEN?.trim() ?? "";
  if (!token || token === PLACEHOLDER_HA_TOKEN) {
    throw new Error(
      "VITE_HA_TOKEN must be set to a valid Home Assistant long-lived access token when VITE_HA_MODE=live",
    );
  }

  const haUrl = normalizeHttpOrigin(env.VITE_HA_URL, "VITE_HA_URL");
  const devProxySetting = env.VITE_HA_DEV_PROXY?.trim().toLowerCase();
  const useDevProxy = devProxySetting !== "false";

  if (useDevProxy) {
    const proxyOrigin = normalizeHttpOrigin(
      runtimeOrigin ?? (typeof window !== "undefined" ? window.location.origin : undefined),
      "runtimeOrigin",
    );
    return {
      mode: "live",
      hassUrl: proxyOrigin,
      token,
      viaDevProxy: true,
    };
  }

  return {
    mode: "live",
    hassUrl: haUrl,
    token,
    viaDevProxy: false,
  };
}

/**
 * Instantiate the appropriate HaClientAdapter (Demo FakeHaClient or LiveHaClient).
 */
export function createAppHaClient<
  TAuth = never,
  TConn extends import("./liveHaClient").LiveHaConnection = import("./liveHaClient").LiveHaConnection,
>(options: CreateAppHaClientOptions<TAuth, TConn>): HaClientAdapter {
  const resolved = resolveHaClientConfig(options.env, options.runtimeOrigin);

  if (resolved.mode === "demo") {
    if (options.configLoader instanceof DemoConfigLoader) {
      return createDemoHaClient(options.configLoader);
    }
    const client = createDemoHaClient();
    if (options.configLoader) {
      const resolvedUrl = options.configLoader.resolveAssetUrl("demo/camera-porch.svg");
      if (typeof resolvedUrl === "string") {
        client.setCameraCapabilities("camera.demo_front_porch", {
          snapshotUrl: resolvedUrl,
          streamTypes: ["snapshot"],
        });
      }
    }
    return client;
  }

  return new LiveHaClient({
    hassUrl: resolved.hassUrl,
    token: resolved.token,
    ...(options.liveTransport ? { transport: options.liveTransport } : {}),
  });
}
