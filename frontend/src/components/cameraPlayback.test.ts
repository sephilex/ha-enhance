import { describe, expect, it, vi } from "vitest";
import {
  CANONICAL_STREAM_PRIORITY,
  buildPlaybackChain,
  buildRefreshSnapshotUrl,
  detectCameraPlaybackSupport,
  nextFallbackTier,
} from "./cameraPlayback";
import type { CameraCapabilities } from "../contracts";

describe("cameraPlayback", () => {
  it("exposes canonical stream priority webrtc -> hls -> mjpeg -> snapshot", () => {
    expect(CANONICAL_STREAM_PRIORITY).toEqual(["webrtc", "hls", "mjpeg", "snapshot"]);
  });

  it("detects WebRTC and Safari 15.6 native HLS via canPlayType without User-Agent sniffing", () => {
    const canPlayType = vi.fn((mime: string) =>
      mime === "application/vnd.apple.mpegurl" ? "maybe" : "",
    );

    const safariSupport = detectCameraPlaybackSupport({
      RTCPeerConnection: function MockRtc() {} as unknown as typeof RTCPeerConnection,
      createVideoElement: () => ({ canPlayType }),
    });

    expect(canPlayType).toHaveBeenCalledWith("application/vnd.apple.mpegurl");
    expect(safariSupport).toEqual({
      webrtc: true,
      nativeHls: true,
      mjpeg: true,
      snapshot: true,
    });

    const chromeLikeNoNativeHls = detectCameraPlaybackSupport({
      RTCPeerConnection: undefined,
      createVideoElement: () => ({ canPlayType: () => "" }),
    });

    expect(chromeLikeNoNativeHls).toEqual({
      webrtc: false,
      nativeHls: false,
      mjpeg: true,
      snapshot: true,
    });

    const altMimeSupport = detectCameraPlaybackSupport({
      RTCPeerConnection: undefined,
      createVideoElement: () => ({
        canPlayType: (mime: string) =>
          mime === "application/x-mpegURL" ? "probably" : "",
      }),
    });
    expect(altMimeSupport.nativeHls).toBe(true);
  });

  it("builds capability-ordered playback chain skipping unsupported tiers and preserving snapshot fallback", () => {
    const caps: CameraCapabilities = {
      snapshotUrl: "/api/camera_proxy/camera.porch",
      streamTypes: ["mjpeg", "webrtc", "hls"],
      getStreamUrl: async (type) => `/stream/${type}`,
      negotiateWebRtc: async () => ({ answerSdp: "v=0" }),
    };

    expect(
      buildPlaybackChain(caps, {
        webrtc: true,
        nativeHls: true,
        mjpeg: true,
        snapshot: true,
      }),
    ).toEqual(["webrtc", "hls", "mjpeg", "snapshot"]);

    // Safari / WebView without RTCPeerConnection falls through directly to native HLS -> MJPEG -> snapshot
    expect(
      buildPlaybackChain(caps, {
        webrtc: false,
        nativeHls: true,
        mjpeg: true,
        snapshot: true,
      }),
    ).toEqual(["hls", "mjpeg", "snapshot"]);

    // Browser without native HLS or WebRTC skips both and falls back to MJPEG -> snapshot
    expect(
      buildPlaybackChain(caps, {
        webrtc: false,
        nativeHls: false,
        mjpeg: true,
        snapshot: true,
      }),
    ).toEqual(["mjpeg", "snapshot"]);
  });

  it("omits live tiers that lack required transport callbacks", () => {
    const snapshotOnlyCaps: CameraCapabilities = {
      snapshotUrl: "/demo/camera-porch.svg",
      streamTypes: ["webrtc", "hls", "mjpeg"],
    };

    expect(
      buildPlaybackChain(snapshotOnlyCaps, {
        webrtc: true,
        nativeHls: true,
        mjpeg: true,
        snapshot: true,
      }),
    ).toEqual(["snapshot"]);

    const webrtcViaNegotiateOnly: CameraCapabilities = {
      snapshotUrl: "",
      streamTypes: ["webrtc", "hls"],
      negotiateWebRtc: async () => ({ answerSdp: "v=0" }),
    };

    expect(
      buildPlaybackChain(webrtcViaNegotiateOnly, {
        webrtc: true,
        nativeHls: true,
        mjpeg: true,
        snapshot: true,
      }),
    ).toEqual(["webrtc"]);
  });

  it("advances to next fallback tier or returns null at end of chain", () => {
    const chain = ["webrtc", "hls", "mjpeg", "snapshot"] as const;
    expect(nextFallbackTier(chain, "webrtc")).toBe("hls");
    expect(nextFallbackTier(chain, "hls")).toBe("mjpeg");
    expect(nextFallbackTier(chain, "mjpeg")).toBe("snapshot");
    expect(nextFallbackTier(chain, "snapshot")).toBeNull();
  });

  it("builds cache-busted snapshot refresh URLs for http(s) and relative paths while leaving data/blob untouched", () => {
    expect(buildRefreshSnapshotUrl("/demo/camera-porch.svg", 1000)).toBe(
      "/demo/camera-porch.svg?_ts=1000",
    );
    expect(buildRefreshSnapshotUrl("/api/camera_proxy/cam?token=abc&_ts=500#frag", 2000)).toBe(
      "/api/camera_proxy/cam?token=abc&_ts=2000#frag",
    );
    expect(buildRefreshSnapshotUrl("https://homeassistant.local:8123/api/cam?a=1", 3000)).toBe(
      "https://homeassistant.local:8123/api/cam?a=1&_ts=3000",
    );
    expect(buildRefreshSnapshotUrl("data:image/png;base64,AAAA", 4000)).toBe(
      "data:image/png;base64,AAAA",
    );
    expect(buildRefreshSnapshotUrl("blob:https://homeassistant.local/123", 5000)).toBe(
      "blob:https://homeassistant.local/123",
    );
    expect(buildRefreshSnapshotUrl("", 6000)).toBe("");
  });
});
