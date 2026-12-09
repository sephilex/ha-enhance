export interface HaDevProxyEntry {
  target: string;
  changeOrigin: boolean;
  ws?: boolean;
}

export type HaDevProxyMap = Record<"/api/websocket" | "/api" | "/local", HaDevProxyEntry>;

/**
 * Normalize a developer's Home Assistant base URL into Vite dev proxy routes.
 * Returns undefined when unset, blank, or not an http(s) URL.
 */
export function buildHaDevProxy(haUrl: string | undefined): HaDevProxyMap | undefined {
  const trimmed = haUrl?.trim();
  if (!trimmed) {
    return undefined;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return undefined;
  }

  const target = parsed.origin.replace(/\/+$/, "");
  return {
    "/api/websocket": {
      target,
      ws: true,
      changeOrigin: true,
    },
    "/api": {
      target,
      changeOrigin: true,
    },
    "/local": {
      target,
      changeOrigin: true,
    },
  };
}
