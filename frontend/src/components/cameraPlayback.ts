import type { CameraCapabilities, CameraStreamType } from "../contracts";

export const CANONICAL_STREAM_PRIORITY: readonly CameraStreamType[] = [
  "webrtc",
  "hls",
  "mjpeg",
  "snapshot",
];

export const DEFAULT_STREAM_NEGOTIATION_TIMEOUT_MS = 8000;
export const DEFAULT_SNAPSHOT_REFRESH_MS = 3000;

export interface CameraPlaybackSupport {
  webrtc: boolean;
  nativeHls: boolean;
  mjpeg: boolean;
  snapshot: boolean;
}

export interface CameraPlaybackProbe {
  RTCPeerConnection?: unknown;
  createVideoElement?: () => Pick<HTMLVideoElement, "canPlayType"> | null;
}

const HLS_MIME_TYPES = [
  "application/vnd.apple.mpegurl",
  "application/x-mpegURL",
] as const;

const NON_CACHE_BUSTABLE_PROTOCOL_RE = /^(?:data:|blob:)/i;

/**
 * Feature-detect browser media playback support without User-Agent sniffing.
 * Safari 15.6 supports native HLS directly via HTMLVideoElement.canPlayType().
 */
export function detectCameraPlaybackSupport(
  probe?: CameraPlaybackProbe,
): CameraPlaybackSupport {
  const rtcCtor =
    probe && "RTCPeerConnection" in probe
      ? probe.RTCPeerConnection
      : typeof globalThis !== "undefined"
        ? globalThis.RTCPeerConnection
        : undefined;
  const webrtc = typeof rtcCtor === "function";

  let nativeHls = false;
  const videoEl = probe?.createVideoElement
    ? probe.createVideoElement()
    : typeof document !== "undefined"
      ? document.createElement("video")
      : null;

  if (videoEl && typeof videoEl.canPlayType === "function") {
    nativeHls = HLS_MIME_TYPES.some((mime) => {
      try {
        const result = videoEl.canPlayType(mime);
        return result === "probably" || result === "maybe";
      } catch {
        return false;
      }
    });
  }

  return {
    webrtc,
    nativeHls,
    mjpeg: true,
    snapshot: true,
  };
}

function isTierSupportedByCapabilities(
  tier: CameraStreamType,
  capabilities: CameraCapabilities,
  support: CameraPlaybackSupport,
): boolean {
  switch (tier) {
    case "webrtc":
      return (
        support.webrtc &&
        (typeof capabilities.negotiateWebRtc === "function" ||
          typeof capabilities.getStreamUrl === "function")
      );
    case "hls":
      return support.nativeHls && typeof capabilities.getStreamUrl === "function";
    case "mjpeg":
      return support.mjpeg && typeof capabilities.getStreamUrl === "function";
    case "snapshot":
      return (
        support.snapshot &&
        (capabilities.snapshotUrl.trim().length > 0 ||
          capabilities.streamTypes.includes("snapshot"))
      );
  }
}

/**
 * Build an ordered fallback playback chain from camera capabilities and browser support.
 */
export function buildPlaybackChain(
  capabilities: CameraCapabilities,
  support: CameraPlaybackSupport,
): CameraStreamType[] {
  const advertised = new Set<CameraStreamType>(capabilities.streamTypes);
  const chain: CameraStreamType[] = [];

  for (const tier of CANONICAL_STREAM_PRIORITY) {
    if (tier === "snapshot") {
      if (isTierSupportedByCapabilities("snapshot", capabilities, support)) {
        chain.push("snapshot");
      }
      continue;
    }

    if (
      advertised.has(tier) &&
      isTierSupportedByCapabilities(tier, capabilities, support)
    ) {
      chain.push(tier);
    }
  }

  return chain;
}

/**
 * Return the next fallback tier after a failed tier, or null if exhausted.
 */
export function nextFallbackTier(
  chain: readonly CameraStreamType[],
  failedTier: CameraStreamType,
): CameraStreamType | null {
  const idx = chain.indexOf(failedTier);
  if (idx < 0 || idx + 1 >= chain.length) {
    return null;
  }
  return chain[idx + 1] ?? null;
}

/**
 * Append or update a `_ts` cache-buster on http(s) and path URLs for periodic snapshot refreshes.
 * Leaves `data:` and `blob:` URLs untouched.
 */
export function buildRefreshSnapshotUrl(
  baseUrl: string,
  cacheBustToken: string | number,
): string {
  const trimmed = baseUrl.trim();
  if (!trimmed) {
    return "";
  }
  if (NON_CACHE_BUSTABLE_PROTOCOL_RE.test(trimmed)) {
    return trimmed;
  }

  const hashIndex = trimmed.indexOf("#");
  const beforeHash = hashIndex >= 0 ? trimmed.slice(0, hashIndex) : trimmed;
  const hash = hashIndex >= 0 ? trimmed.slice(hashIndex) : "";

  const queryIndex = beforeHash.indexOf("?");
  const pathPart = queryIndex >= 0 ? beforeHash.slice(0, queryIndex) : beforeHash;
  const queryPart = queryIndex >= 0 ? beforeHash.slice(queryIndex + 1) : "";

  const params = new URLSearchParams(queryPart);
  params.set("_ts", String(cacheBustToken));
  const search = params.toString();

  return `${pathPart}${search ? `?${search}` : ""}${hash}`;
}
