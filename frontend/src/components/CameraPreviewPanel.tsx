import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CameraCapabilities, CameraStreamType, HaClientAdapter } from "../contracts";
import {
  DEFAULT_SNAPSHOT_REFRESH_MS,
  DEFAULT_STREAM_NEGOTIATION_TIMEOUT_MS,
  buildPlaybackChain,
  buildRefreshSnapshotUrl,
  detectCameraPlaybackSupport,
  nextFallbackTier,
  type CameraPlaybackProbe,
} from "./cameraPlayback";
import styles from "./CameraPreviewPanel.module.css";

export interface CameraPreviewPanelProps {
  entityId: string;
  label: string;
  haClient: HaClientAdapter;
  feedState?: string;
  negotiationTimeoutMs?: number;
  snapshotRefreshMs?: number;
  playbackProbe?: CameraPlaybackProbe;
}

type StreamPhase = "idle" | "connecting" | "live" | "fallback";

const TIER_LABELS: Record<CameraStreamType, string> = {
  webrtc: "WebRTC",
  hls: "HLS",
  mjpeg: "MJPEG",
  snapshot: "Snapshot",
};

function stopStreamTracks(stream: MediaStream | MediaProvider | null): void {
  if (!stream || typeof stream !== "object") {
    return;
  }
  const maybeStream = stream as { getTracks?: () => Array<{ stop?: () => void }> };
  if (typeof maybeStream.getTracks === "function") {
    for (const track of maybeStream.getTracks()) {
      try {
        track.stop?.();
      } catch {
        // Ignore stop errors on already-ended tracks.
      }
    }
  }
}

function detachVideoElement(video: HTMLVideoElement | null): void {
  if (!video) {
    return;
  }
  video.onloadeddata = null;
  video.onplaying = null;
  video.onerror = null;
  stopStreamTracks(video.srcObject);
  video.srcObject = null;
  video.removeAttribute("src");
  if (typeof video.load === "function") {
    try {
      video.load();
    } catch {
      // Ignore load errors during teardown.
    }
  }
}

function closePeerConnection(pc: RTCPeerConnection | null): void {
  if (!pc) {
    return;
  }
  pc.ontrack = null;
  pc.oniceconnectionstatechange = null;
  pc.onconnectionstatechange = null;

  try {
    if (typeof pc.getTransceivers === "function") {
      for (const transceiver of pc.getTransceivers()) {
        try {
          (transceiver as { stop?: () => void }).stop?.();
        } catch {
          // Ignore transceiver stop errors during teardown.
        }
      }
    }
    if (typeof pc.getReceivers === "function") {
      for (const receiver of pc.getReceivers()) {
        try {
          receiver.track?.stop?.();
        } catch {
          // Ignore receiver track stop errors.
        }
      }
    }
    if (typeof pc.getSenders === "function") {
      for (const sender of pc.getSenders()) {
        try {
          sender.track?.stop?.();
        } catch {
          // Ignore sender track stop errors.
        }
      }
    }
  } finally {
    try {
      pc.close();
    } catch {
      // Ignore close errors.
    }
  }
}

/**
 * Snapshot-first single camera preview panel with capability-based playback & fallback.
 */
export function CameraPreviewPanel({
  entityId,
  label,
  haClient,
  feedState,
  negotiationTimeoutMs = DEFAULT_STREAM_NEGOTIATION_TIMEOUT_MS,
  snapshotRefreshMs,
  playbackProbe,
}: CameraPreviewPanelProps) {
  const [loadingCaps, setLoadingCaps] = useState(true);
  const [capabilities, setCapabilities] = useState<CameraCapabilities | null>(null);
  const [chain, setChain] = useState<CameraStreamType[]>([]);
  const [activeTier, setActiveTier] = useState<CameraStreamType | null>(null);
  const [streamPhase, setStreamPhase] = useState<StreamPhase>("idle");
  const [snapshotSrc, setSnapshotSrc] = useState("");
  const [mjpegUrl, setMjpegUrl] = useState<string | null>(null);
  const [restartSeq, setRestartSeq] = useState(0);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const mjpegImgRef = useRef<HTMLImageElement | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const negotiationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const snapshotIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const epochRef = useRef(0);
  const activeTierRef = useRef<CameraStreamType | null>(null);
  const chainRef = useRef<CameraStreamType[]>([]);
  const isHiddenRef = useRef(false);

  activeTierRef.current = activeTier;
  chainRef.current = chain;

  const support = useMemo(
    () => detectCameraPlaybackSupport(playbackProbe),
    [playbackProbe],
  );

  const clearTimers = useCallback(() => {
    if (negotiationTimerRef.current !== null) {
      clearTimeout(negotiationTimerRef.current);
      negotiationTimerRef.current = null;
    }
    if (snapshotIntervalRef.current !== null) {
      clearInterval(snapshotIntervalRef.current);
      snapshotIntervalRef.current = null;
    }
  }, []);

  const teardownStreamResources = useCallback(() => {
    epochRef.current += 1;
    clearTimers();

    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }

    if (pcRef.current) {
      closePeerConnection(pcRef.current);
      pcRef.current = null;
    }

    detachVideoElement(videoRef.current);

    if (mjpegImgRef.current) {
      mjpegImgRef.current.removeAttribute("src");
    }
  }, [clearTimers]);

  const advanceFromFailedTier = useCallback(
    (failedTier: CameraStreamType) => {
      if (
        isHiddenRef.current ||
        (typeof document !== "undefined" && document.visibilityState === "hidden") ||
        activeTierRef.current !== failedTier
      ) {
        return;
      }
      teardownStreamResources();
      setMjpegUrl(null);
      const next = nextFallbackTier(chainRef.current, failedTier);
      activeTierRef.current = next;
      setActiveTier(next);
      setStreamPhase(next === "snapshot" ? "fallback" : next ? "connecting" : "idle");
    },
    [teardownStreamResources],
  );

  // Load capabilities snapshot-first; pause & tear down when tab is hidden, restart when visible.
  useEffect(() => {
    let mounted = true;

    const startCapabilitiesFetch = () => {
      if (!mounted) {
        return;
      }
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        isHiddenRef.current = true;
        return;
      }
      isHiddenRef.current = false;

      teardownStreamResources();
      const epoch = epochRef.current;
      const controller = new AbortController();
      abortControllerRef.current = controller;

      setLoadingCaps(true);
      setCapabilities(null);
      setChain([]);
      activeTierRef.current = null;
      setActiveTier(null);
      setStreamPhase("idle");
      setSnapshotSrc("");
      setMjpegUrl(null);

      void haClient
        .getCameraCapabilities(entityId)
        .then((caps) => {
          if (!mounted || controller.signal.aborted || epoch !== epochRef.current) {
            return;
          }
          const resolvedChain = buildPlaybackChain(caps, support);
          const initialTier = resolvedChain[0] ?? null;

          setLoadingCaps(false);
          setCapabilities(caps);
          setChain(resolvedChain);
          setSnapshotSrc(caps.snapshotUrl.trim());
          activeTierRef.current = initialTier;
          setActiveTier(initialTier);
          setStreamPhase(
            initialTier === "snapshot"
              ? "fallback"
              : initialTier
                ? "connecting"
                : "idle",
          );
        })
        .catch(() => {
          if (!mounted || controller.signal.aborted || epoch !== epochRef.current) {
            return;
          }
          setLoadingCaps(false);
          setCapabilities({ snapshotUrl: "", streamTypes: ["snapshot"] });
          setChain([]);
          activeTierRef.current = null;
          setActiveTier(null);
          setSnapshotSrc("");
          setStreamPhase("idle");
        });
    };

    const handleVisibilityChange = () => {
      if (!mounted) {
        return;
      }
      if (document.visibilityState === "hidden") {
        isHiddenRef.current = true;
        activeTierRef.current = null;
        teardownStreamResources();
        setMjpegUrl(null);
        setActiveTier(null);
        setStreamPhase("idle");
      } else if (document.visibilityState === "visible") {
        isHiddenRef.current = false;
        setRestartSeq((seq) => seq + 1);
      }
    };

    startCapabilitiesFetch();
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }

    return () => {
      mounted = false;
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
      teardownStreamResources();
    };
  }, [entityId, haClient, support, restartSeq, teardownStreamResources]);

  // Execute the active playback tier.
  useEffect(() => {
    if (loadingCaps || !capabilities || !activeTier) {
      return;
    }
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      return;
    }

    const epoch = ++epochRef.current;
    const controller = new AbortController();
    abortControllerRef.current = controller;
    let tierTerminated = false;

    const isStale = () => controller.signal.aborted || epoch !== epochRef.current;

    const failCurrentTier = () => {
      if (tierTerminated || isStale()) {
        return;
      }
      tierTerminated = true;
      advanceFromFailedTier(activeTier);
    };

    if (activeTier === "snapshot") {
      const baseUrl = capabilities.snapshotUrl.trim();
      setSnapshotSrc(baseUrl);
      if (!baseUrl) {
        return () => {
          teardownStreamResources();
        };
      }

      const intervalMs = Math.max(
        250,
        snapshotRefreshMs ?? capabilities.snapshotRefreshMs ?? DEFAULT_SNAPSHOT_REFRESH_MS,
      );
      snapshotIntervalRef.current = setInterval(() => {
        if (isStale()) {
          return;
        }
        setSnapshotSrc(buildRefreshSnapshotUrl(baseUrl, Date.now()));
      }, intervalMs);

      return () => {
        clearTimers();
      };
    }

    // Bounded negotiation/load timeout for live tiers
    negotiationTimerRef.current = setTimeout(() => {
      failCurrentTier();
    }, negotiationTimeoutMs);

    const markLive = () => {
      if (tierTerminated || isStale()) {
        return;
      }
      if (negotiationTimerRef.current !== null) {
        clearTimeout(negotiationTimerRef.current);
        negotiationTimerRef.current = null;
      }
      setStreamPhase("live");
    };

    if (activeTier === "webrtc") {
      const rtcCtor =
        playbackProbe && "RTCPeerConnection" in playbackProbe
          ? (playbackProbe.RTCPeerConnection as typeof RTCPeerConnection | undefined)
          : typeof globalThis !== "undefined"
            ? globalThis.RTCPeerConnection
            : undefined;

      if (typeof rtcCtor !== "function") {
        failCurrentTier();
        return;
      }

      const videoEl = videoRef.current;
      if (!videoEl) {
        failCurrentTier();
        return;
      }

      const pc = new rtcCtor();
      pcRef.current = pc;

      if (typeof pc.addTransceiver === "function") {
        try {
          pc.addTransceiver("video", { direction: "recvonly" });
          pc.addTransceiver("audio", { direction: "recvonly" });
        } catch {
          // Ignore if mock/browser rejects audio transceiver.
        }
      }

      videoEl.onloadeddata = markLive;
      videoEl.onplaying = markLive;
      videoEl.onerror = () => {
        failCurrentTier();
      };

      pc.oniceconnectionstatechange = () => {
        if (pc.iceConnectionState === "failed" || pc.iceConnectionState === "closed") {
          failCurrentTier();
        }
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "failed" || pc.connectionState === "closed") {
          failCurrentTier();
        }
      };

      pc.ontrack = (event: RTCTrackEvent) => {
        if (isStale()) {
          return;
        }
        let stream = event.streams?.[0] ?? null;
        if (!stream && typeof MediaStream === "function") {
          if (
            videoEl.srcObject instanceof MediaStream &&
            typeof videoEl.srcObject.addTrack === "function"
          ) {
            videoEl.srcObject.addTrack(event.track);
            stream = videoEl.srcObject;
          } else {
            stream = new MediaStream([event.track]);
          }
        }
        if (stream) {
          if (videoEl.srcObject !== stream) {
            videoEl.srcObject = stream;
          }
          if (typeof videoEl.play === "function") {
            void videoEl.play().catch(() => {
              // Autoplay rejections on muted inline video are tolerated; timeout/error handles stall.
            });
          }
        }
      };

      void (async () => {
        try {
          const offer = await pc.createOffer();
          if (isStale()) return;
          await pc.setLocalDescription(offer);
          if (isStale()) return;

          let answerSdp = "";
          if (typeof capabilities.negotiateWebRtc === "function") {
            const answer = await capabilities.negotiateWebRtc(
              offer.sdp ?? "",
              controller.signal,
            );
            answerSdp = answer.answerSdp;
          } else if (typeof capabilities.getStreamUrl === "function") {
            const signalUrl = await capabilities.getStreamUrl("webrtc");
            if (isStale()) return;
            if (!signalUrl) {
              throw new Error("Missing WebRTC signaling URL");
            }
            const response = await fetch(signalUrl, {
              method: "POST",
              headers: { "Content-Type": "application/sdp" },
              body: offer.sdp ?? "",
              signal: controller.signal,
            });
            if (!response.ok) {
              throw new Error(`WebRTC signaling failed (${response.status})`);
            }
            const contentType = response.headers.get("content-type") ?? "";
            if (contentType.includes("application/json")) {
              const json = (await response.json()) as { answerSdp?: string; sdp?: string };
              answerSdp = json.answerSdp ?? json.sdp ?? "";
            } else {
              answerSdp = await response.text();
            }
          }

          if (isStale()) return;
          if (!answerSdp) {
            throw new Error("Empty WebRTC SDP answer");
          }
          await pc.setRemoteDescription({ type: "answer", sdp: answerSdp });
        } catch {
          failCurrentTier();
        }
      })();

      return () => {
        clearTimers();
        controller.abort();
        if (pcRef.current === pc) {
          closePeerConnection(pc);
          pcRef.current = null;
        }
        detachVideoElement(videoEl);
      };
    }

    if (activeTier === "hls") {
      const videoEl = videoRef.current;
      if (!videoEl || typeof capabilities.getStreamUrl !== "function") {
        failCurrentTier();
        return;
      }

      videoEl.onloadeddata = markLive;
      videoEl.onplaying = markLive;
      videoEl.onerror = () => {
        failCurrentTier();
      };

      void capabilities
        .getStreamUrl("hls")
        .then((hlsUrl) => {
          if (isStale()) return;
          if (!hlsUrl) {
            failCurrentTier();
            return;
          }
          videoEl.src = hlsUrl;
          if (typeof videoEl.play === "function") {
            void videoEl.play().catch(() => {
              // Tolerate autoplay promise rejection; error/timeout covers failure.
            });
          }
        })
        .catch(() => {
          failCurrentTier();
        });

      return () => {
        clearTimers();
        controller.abort();
        detachVideoElement(videoEl);
      };
    }

    if (activeTier === "mjpeg") {
      if (typeof capabilities.getStreamUrl !== "function") {
        failCurrentTier();
        return;
      }

      void capabilities
        .getStreamUrl("mjpeg")
        .then((url) => {
          if (isStale()) return;
          if (!url) {
            failCurrentTier();
            return;
          }
          setMjpegUrl(url);
        })
        .catch(() => {
          failCurrentTier();
        });

      return () => {
        clearTimers();
        controller.abort();
        if (mjpegImgRef.current) {
          mjpegImgRef.current.removeAttribute("src");
        }
      };
    }

    return () => {
      clearTimers();
      controller.abort();
    };
  }, [
    activeTier,
    advanceFromFailedTier,
    capabilities,
    clearTimers,
    loadingCaps,
    negotiationTimeoutMs,
    playbackProbe,
    snapshotRefreshMs,
    teardownStreamResources,
  ]);

  const showVideoElement = activeTier === "webrtc" || activeTier === "hls";
  const isLive = streamPhase === "live";
  const showSnapshot =
    snapshotSrc.length > 0 && !(isLive && (showVideoElement || (activeTier === "mjpeg" && mjpegUrl)));
  const showNoSnapshot =
    !loadingCaps &&
    !snapshotSrc &&
    !isLive &&
    (activeTier === null || activeTier === "snapshot");

  const handleMjpegLoad = () => {
    if (
      isHiddenRef.current ||
      (typeof document !== "undefined" && document.visibilityState === "hidden") ||
      activeTierRef.current !== "mjpeg"
    ) {
      return;
    }
    if (negotiationTimerRef.current !== null) {
      clearTimeout(negotiationTimerRef.current);
      negotiationTimerRef.current = null;
    }
    setStreamPhase("live");
  };

  const handleMjpegError = () => {
    if (
      isHiddenRef.current ||
      (typeof document !== "undefined" && document.visibilityState === "hidden") ||
      activeTierRef.current !== "mjpeg"
    ) {
      return;
    }
    advanceFromFailedTier("mjpeg");
  };

  return (
    <div className={styles.panel}>
      <div className={styles.statRow}>
        <span className={styles.statLabel}>Feed Status</span>
        <span className={styles.statValue}>{feedState ?? "unknown"}</span>
      </div>

      {loadingCaps ? (
        <p className={styles.statusText}>Loading camera capabilities…</p>
      ) : (
        <>
          {(showSnapshot || showVideoElement || (activeTier === "mjpeg" && mjpegUrl)) && (
            <div className={styles.mediaFrame}>
              {showSnapshot && (
                <img
                  src={snapshotSrc}
                  alt={`${label} snapshot`}
                  className={styles.mediaElement}
                />
              )}
              {showVideoElement && (
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  className={isLive ? styles.mediaElement : styles.hiddenMediaElement}
                />
              )}
              {activeTier === "mjpeg" && mjpegUrl && (
                <img
                  ref={mjpegImgRef}
                  src={mjpegUrl}
                  alt={`${label} live stream`}
                  className={isLive ? styles.mediaElement : styles.hiddenMediaElement}
                  onLoad={handleMjpegLoad}
                  onError={handleMjpegError}
                />
              )}
              {activeTier && (
                <span className={styles.overlayBadge}>
                  {activeTier === "snapshot"
                    ? TIER_LABELS[activeTier]
                    : isLive
                      ? TIER_LABELS[activeTier]
                      : `Connecting ${TIER_LABELS[activeTier]}…`}
                </span>
              )}
            </div>
          )}

          {showNoSnapshot && (
            <p className={styles.statusText}>No snapshot available</p>
          )}

          {!showSnapshot && !isLive && activeTier && activeTier !== "snapshot" && (
            <p className={styles.statusText}>Connecting live stream…</p>
          )}
        </>
      )}

      {capabilities && (
        <div className={styles.statRow}>
          <span className={styles.statLabel}>Streams</span>
          <span className={styles.statValue}>
            {capabilities.streamTypes.join(", ")}
          </span>
        </div>
      )}
    </div>
  );
}
