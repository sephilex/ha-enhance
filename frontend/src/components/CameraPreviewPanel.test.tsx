import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeHaClient } from "../adapters/fakeHaClient";
import type { CameraCapabilities, ConfigLoader } from "../contracts";
import { DashboardProvider } from "../state/DashboardContext";
import { createDashboardStore } from "../state/createDashboardStore";
import type { DashboardConfig } from "../schema/dashboardConfig";
import { CameraPreviewPanel } from "./CameraPreviewPanel";
import { ModalHost } from "./ModalHost";

function createTestConfig(): DashboardConfig {
  return {
    schemaVersion: 1,
    dashboard: {
      title: "Test Home",
      defaultFloorId: "ground",
    },
    floors: [
      {
        id: "ground",
        name: "Ground",
        order: 0,
        v2d: {
          baseImage: "/demo/ground.svg",
          sourceWidth: 1000,
          sourceHeight: 600,
        },
      },
    ],
    entities: [
      {
        id: "cam-front-porch",
        entityId: "camera.front_porch",
        floorId: "ground",
        label: "Front Porch",
        kind: "camera",
        views: {
          v2d: { x: 0.2, y: 0.2 },
        },
      },
      {
        id: "cam-back-yard",
        entityId: "camera.back_yard",
        floorId: "ground",
        label: "Back Yard",
        kind: "camera",
        views: {
          v2d: { x: 0.8, y: 0.2 },
        },
      },
    ],
  };
}

class MockMediaStream {
  readonly tracks: Array<{ stop: ReturnType<typeof vi.fn> }>;
  constructor(tracks: Array<{ stop: ReturnType<typeof vi.fn> }> = [{ stop: vi.fn() }]) {
    this.tracks = tracks;
  }
  addTrack(track: { stop: ReturnType<typeof vi.fn> }) {
    this.tracks.push(track);
  }
  getTracks() {
    return this.tracks;
  }
}

interface MockRtcInstance {
  iceConnectionState: string;
  connectionState: string;
  ontrack: ((ev: { streams: MockMediaStream[]; track: { stop: ReturnType<typeof vi.fn> } }) => void) | null;
  oniceconnectionstatechange: (() => void) | null;
  onconnectionstatechange: (() => void) | null;
  addTransceiver: ReturnType<typeof vi.fn>;
  getTransceivers: ReturnType<typeof vi.fn>;
  createOffer: ReturnType<typeof vi.fn>;
  setLocalDescription: ReturnType<typeof vi.fn>;
  setRemoteDescription: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  emitTrack: () => MockMediaStream;
  emitIceState: (state: string) => void;
}

function createRtcConstructorMock() {
  const instances: MockRtcInstance[] = [];
  const trackStops: Array<ReturnType<typeof vi.fn>> = [];
  const transceiverStops: Array<ReturnType<typeof vi.fn>> = [];

  const MockRTCPeerConnection = vi.fn(function MockRtc(this: MockRtcInstance) {
    const trackStop = vi.fn();
    const transceiverStop = vi.fn();
    trackStops.push(trackStop);
    transceiverStops.push(transceiverStop);

    const instance: MockRtcInstance = {
      iceConnectionState: "new",
      connectionState: "new",
      ontrack: null,
      oniceconnectionstatechange: null,
      onconnectionstatechange: null,
      addTransceiver: vi.fn(() => ({ stop: transceiverStop })),
      getTransceivers: vi.fn(() => [{ stop: transceiverStop }]),
      createOffer: vi.fn(async () => ({ type: "offer", sdp: "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n" })),
      setLocalDescription: vi.fn(async () => {}),
      setRemoteDescription: vi.fn(async () => {}),
      close: vi.fn(() => {
        instance.iceConnectionState = "closed";
        instance.connectionState = "closed";
      }),
      emitTrack: () => {
        const stream = new MockMediaStream([{ stop: trackStop }]);
        instance.ontrack?.({
          streams: [stream],
          track: { stop: trackStop },
        });
        return stream;
      },
      emitIceState: (state: string) => {
        instance.iceConnectionState = state;
        instance.oniceconnectionstatechange?.();
      },
    };
    instances.push(instance);
    return instance;
  });

  return { MockRTCPeerConnection, instances, trackStops, transceiverStops };
}

async function flushPromises() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("CameraPreviewPanel & ModalHost single-camera behavior", () => {
  let playSpy: ReturnType<typeof vi.spyOn> | null = null;
  let loadSpy: ReturnType<typeof vi.spyOn> | null = null;
  let originalVisibilityState: PropertyDescriptor | undefined;

  beforeEach(() => {
    originalVisibilityState = Object.getOwnPropertyDescriptor(document, "visibilityState");
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "visible",
    });

    playSpy = vi
      .spyOn(HTMLMediaElement.prototype, "play")
      .mockImplementation(async () => undefined);
    loadSpy = vi
      .spyOn(HTMLMediaElement.prototype, "load")
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    playSpy?.mockRestore();
    loadSpy?.mockRestore();
    vi.unstubAllGlobals();
    if (originalVisibilityState) {
      Object.defineProperty(document, "visibilityState", originalVisibilityState);
    } else {
      delete (document as { visibilityState?: string }).visibilityState;
    }
  });

  it("renders snapshot immediately while negotiating live WebRTC in background (zero black screen)", async () => {
    const client = new FakeHaClient();
    const { MockRTCPeerConnection, instances } = createRtcConstructorMock();
    vi.stubGlobal("RTCPeerConnection", MockRTCPeerConnection);
    vi.stubGlobal("MediaStream", MockMediaStream);

    let resolveNegotiation!: (res: { answerSdp: string }) => void;
    client.setCameraCapabilities("camera.front_porch", {
      snapshotUrl: "/demo/camera-porch.svg",
      streamTypes: ["webrtc", "snapshot"],
      negotiateWebRtc: vi.fn(
        () =>
          new Promise<{ answerSdp: string }>((resolve) => {
            resolveNegotiation = resolve;
          }),
      ),
    });

    const { container } = render(
      <CameraPreviewPanel
        entityId="camera.front_porch"
        label="Front Porch"
        haClient={client}
        feedState="streaming"
        playbackProbe={{
          RTCPeerConnection: MockRTCPeerConnection,
          createVideoElement: () => ({ canPlayType: () => "" }),
        }}
      />,
    );

    expect(screen.getByText(/Loading camera capabilities/i)).toBeInTheDocument();
    await flushPromises();

    // Snapshot is visible immediately with exact initial URL (no cache-buster)
    const snapshotImg = screen.getByRole("img", { name: /Front Porch snapshot/i });
    expect(snapshotImg).toHaveAttribute("src", "/demo/camera-porch.svg");

    // WebRTC negotiation started in background; snapshot remains visible until video plays
    expect(instances).toHaveLength(1);
    const videoEl = container.querySelector("video") as HTMLVideoElement;
    expect(videoEl).not.toBeNull();

    await act(async () => {
      resolveNegotiation({ answerSdp: "v=0\r\na=answer\r\n" });
      await Promise.resolve();
      await Promise.resolve();
    });

    act(() => {
      instances[0]?.emitTrack();
    });
    expect(videoEl.srcObject).toBeInstanceOf(MockMediaStream);

    // Snapshot remains visible until first frame plays
    expect(screen.getByRole("img", { name: /Front Porch snapshot/i })).toBeVisible();
    expect(screen.getByText("Connecting WebRTC…")).toBeInTheDocument();

    fireEvent(videoEl, new Event("playing"));
    expect(screen.getByText("WebRTC")).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: /Front Porch snapshot/i })).not.toBeInTheDocument();
  });

  it("detects Safari 15.6 native HLS via canPlayType and switches from snapshot to live video on loadeddata", async () => {
    const client = new FakeHaClient();
    const canPlayType = vi.fn((mime: string) =>
      mime === "application/vnd.apple.mpegurl" ? "probably" : "",
    );
    const getStreamUrl = vi.fn(async (type: string) =>
      type === "hls" ? "https://homeassistant.local/api/hls/abc/playlist.m3u8" : "",
    );

    client.setCameraCapabilities("camera.front_porch", {
      snapshotUrl: "/demo/camera-porch.svg",
      streamTypes: ["hls", "mjpeg", "snapshot"],
      getStreamUrl,
    });

    const { container } = render(
      <CameraPreviewPanel
        entityId="camera.front_porch"
        label="Front Porch"
        haClient={client}
        playbackProbe={{
          RTCPeerConnection: undefined,
          createVideoElement: () => ({ canPlayType }),
        }}
      />,
    );

    await flushPromises();

    expect(canPlayType).toHaveBeenCalledWith("application/vnd.apple.mpegurl");
    expect(getStreamUrl).toHaveBeenCalledWith("hls");
    expect(screen.getByRole("img", { name: /Front Porch snapshot/i })).toHaveAttribute(
      "src",
      "/demo/camera-porch.svg",
    );

    const videoEl = container.querySelector("video") as HTMLVideoElement;
    expect(videoEl).toHaveAttribute(
      "src",
      "https://homeassistant.local/api/hls/abc/playlist.m3u8",
    );

    expect(screen.getByText("Connecting HLS…")).toBeInTheDocument();
    fireEvent(videoEl, new Event("loadeddata"));
    expect(screen.getByText("HLS")).toBeInTheDocument();
  });

  it("falls back through webrtc -> hls -> mjpeg -> snapshot periodic refresh on errors and timeouts", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-09T12:00:00Z"));

    const client = new FakeHaClient();
    const { MockRTCPeerConnection, instances } = createRtcConstructorMock();
    vi.stubGlobal("RTCPeerConnection", MockRTCPeerConnection);
    vi.stubGlobal("MediaStream", MockMediaStream);

    const negotiateWebRtc = vi.fn(async () => {
      throw new Error("ICE failed");
    });
    const getStreamUrl = vi.fn(async (type: string) => {
      if (type === "hls") return "https://homeassistant.local/hls.m3u8";
      if (type === "mjpeg") return "https://homeassistant.local/mjpeg";
      return "";
    });

    client.setCameraCapabilities("camera.front_porch", {
      snapshotUrl: "/api/camera_proxy/camera.front_porch",
      streamTypes: ["webrtc", "hls", "mjpeg", "snapshot"],
      negotiateWebRtc,
      getStreamUrl,
      snapshotRefreshMs: 2500,
    });

    const { container } = render(
      <CameraPreviewPanel
        entityId="camera.front_porch"
        label="Front Porch"
        haClient={client}
        negotiationTimeoutMs={5000}
        playbackProbe={{
          RTCPeerConnection: MockRTCPeerConnection,
          createVideoElement: () => ({ canPlayType: () => "maybe" }),
        }}
      />,
    );

    await flushPromises();

    // 1. WebRTC failed -> tore down PC and fell back to HLS
    expect(negotiateWebRtc).toHaveBeenCalledTimes(1);
    expect(instances[0]?.close).toHaveBeenCalledTimes(1);
    expect(getStreamUrl).toHaveBeenCalledWith("hls");

    const videoEl = container.querySelector("video") as HTMLVideoElement;
    expect(videoEl).toHaveAttribute("src", "https://homeassistant.local/hls.m3u8");

    // 2. HLS times out after 5000ms -> tears down video and falls back to MJPEG
    await act(async () => {
      vi.advanceTimersByTime(5000);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(videoEl.getAttribute("src")).toBeNull();
    expect(videoEl.srcObject).toBeNull();
    expect(getStreamUrl).toHaveBeenCalledWith("mjpeg");

    const mjpegImg = screen.getByRole("img", { name: /Front Porch live stream/i });
    expect(mjpegImg).toHaveAttribute("src", "https://homeassistant.local/mjpeg");

    // 3. MJPEG errors -> clears MJPEG src and falls back to snapshot periodic refresh
    fireEvent.error(mjpegImg);
    await flushPromises();

    expect(screen.queryByRole("img", { name: /Front Porch live stream/i })).not.toBeInTheDocument();
    const snapshotImg = screen.getByRole("img", { name: /Front Porch snapshot/i });
    expect(snapshotImg).toHaveAttribute("src", "/api/camera_proxy/camera.front_porch");

    // Periodic refresh ticks append cache-buster
    await act(async () => {
      vi.advanceTimersByTime(2500);
    });
    expect(snapshotImg.getAttribute("src")).toMatch(
      /^\/api\/camera_proxy\/camera\.front_porch\?_ts=\d+$/,
    );
    const firstRefreshSrc = snapshotImg.getAttribute("src");

    await act(async () => {
      vi.advanceTimersByTime(2500);
    });
    expect(snapshotImg.getAttribute("src")).not.toBe(firstRefreshSrc);
  });

  it("does not append cache-buster to data: or blob: snapshot URLs on refresh ticks", async () => {
    vi.useFakeTimers();
    const client = new FakeHaClient();
    client.setCameraCapabilities("camera.front_porch", {
      snapshotUrl: "data:image/svg+xml,<svg/>",
      streamTypes: ["snapshot"],
      snapshotRefreshMs: 1000,
    });

    render(
      <CameraPreviewPanel
        entityId="camera.front_porch"
        label="Front Porch"
        haClient={client}
      />,
    );

    await flushPromises();
    const img = screen.getByRole("img", { name: /Front Porch snapshot/i });
    expect(img).toHaveAttribute("src", "data:image/svg+xml,<svg/>");

    await act(async () => {
      vi.advanceTimersByTime(3000);
    });
    expect(img).toHaveAttribute("src", "data:image/svg+xml,<svg/>");
  });

  it("shows 'No snapshot available' when snapshotUrl is empty and no live stream succeeds", async () => {
    const client = new FakeHaClient();
    client.setCameraCapabilities("camera.front_porch", {
      snapshotUrl: "",
      streamTypes: ["snapshot"],
    });

    render(
      <CameraPreviewPanel
        entityId="camera.front_porch"
        label="Front Porch"
        haClient={client}
      />,
    );

    await flushPromises();
    expect(screen.getByText("No snapshot available")).toBeInTheDocument();
    expect(screen.queryByText(/Loading camera capabilities/i)).not.toBeInTheDocument();
  });

  it("tears down WebRTC, video, timers, and in-flight promises on document.visibilitychange hidden and restarts on visible", async () => {
    vi.useFakeTimers();
    const client = new FakeHaClient();
    const { MockRTCPeerConnection, instances, trackStops } = createRtcConstructorMock();
    vi.stubGlobal("RTCPeerConnection", MockRTCPeerConnection);
    vi.stubGlobal("MediaStream", MockMediaStream);

    const signals: AbortSignal[] = [];
    const negotiateWebRtc = vi.fn(async (_sdp: string, signal?: AbortSignal) => {
      if (signal) signals.push(signal);
      return { answerSdp: "v=0" };
    });

    client.setCameraCapabilities("camera.front_porch", {
      snapshotUrl: "/demo/camera-porch.svg",
      streamTypes: ["webrtc", "snapshot"],
      negotiateWebRtc,
    });

    let visState = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visState,
    });

    const { container } = render(
      <CameraPreviewPanel
        entityId="camera.front_porch"
        label="Front Porch"
        haClient={client}
        playbackProbe={{
          RTCPeerConnection: MockRTCPeerConnection,
          createVideoElement: () => ({ canPlayType: () => "" }),
        }}
      />,
    );

    await flushPromises();
    act(() => {
      instances[0]?.emitTrack();
    });
    const videoEl = container.querySelector("video") as HTMLVideoElement;
    fireEvent(videoEl, new Event("playing"));

    expect(instances).toHaveLength(1);
    expect(videoEl.srcObject).not.toBeNull();

    // Tab hidden -> immediate teardown
    visState = "hidden";
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(instances[0]?.close).toHaveBeenCalledTimes(1);
    expect(trackStops[0]).toHaveBeenCalledTimes(1);
    expect(signals[0]?.aborted).toBe(true);
    expect(videoEl.srcObject).toBeNull();
    expect(videoEl.getAttribute("src")).toBeNull();
    expect(loadSpy).toHaveBeenCalled();

    // Tab visible again -> restarts negotiation cleanly
    visState = "visible";
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await flushPromises();

    expect(instances).toHaveLength(2);
    expect(negotiateWebRtc).toHaveBeenCalledTimes(2);
  });

  it("enforces single active camera modal in ModalHost, switching A -> B and closing tears down all resources", async () => {
    vi.useFakeTimers();
    const client = new FakeHaClient();
    const { MockRTCPeerConnection, instances, trackStops } = createRtcConstructorMock();
    vi.stubGlobal("RTCPeerConnection", MockRTCPeerConnection);
    vi.stubGlobal("MediaStream", MockMediaStream);

    const capsA: CameraCapabilities = {
      snapshotUrl: "/demo/cam-a.svg",
      streamTypes: ["webrtc", "snapshot"],
      negotiateWebRtc: vi.fn(async () => ({ answerSdp: "v=0" })),
    };
    const capsB: CameraCapabilities = {
      snapshotUrl: "/demo/cam-b.svg",
      streamTypes: ["snapshot"],
      snapshotRefreshMs: 2000,
    };
    client.setCameraCapabilities("camera.front_porch", capsA);
    client.setCameraCapabilities("camera.back_yard", capsB);

    const configLoader: ConfigLoader = {
      async loadConfig() {
        return createTestConfig();
      },
      resolveAssetUrl: (rel) => rel,
    };

    const store = createDashboardStore(client, configLoader);
    await store.getState().initialize();

    render(
      <DashboardProvider haClient={client} store={store}>
        <ModalHost />
      </DashboardProvider>,
    );

    // Open camera A
    act(() => {
      store.getState().openEntityControl("camera.front_porch", "camera");
    });
    await flushPromises();

    expect(document.querySelectorAll("dialog")).toHaveLength(1);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "Front Porch" })).toBeInTheDocument();
    expect(within(dialog).getByRole("img", { name: /Front Porch snapshot/i })).toHaveAttribute(
      "src",
      "/demo/cam-a.svg",
    );

    act(() => {
      instances[0]?.emitTrack();
    });
    expect(instances).toHaveLength(1);

    // Switch camera A -> camera B while open -> camera A torn down, single modal shows camera B
    act(() => {
      store.getState().openEntityControl("camera.back_yard", "camera");
    });
    await flushPromises();

    expect(instances[0]?.close).toHaveBeenCalledTimes(1);
    expect(trackStops[0]).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll("dialog")).toHaveLength(1);
    expect(within(dialog).getByRole("heading", { name: "Back Yard" })).toBeInTheDocument();
    const camBSnapshot = within(dialog).getByRole("img", { name: /Back Yard snapshot/i });
    expect(camBSnapshot).toHaveAttribute("src", "/demo/cam-b.svg");

    // Advance timer to confirm periodic refresh active for camera B
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(camBSnapshot.getAttribute("src")).toMatch(/^\/demo\/cam-b\.svg\?_ts=\d+$/);

    // Close modal -> camera B snapshot timer cleared (no further timer leaks)
    const clearIntervalSpy = vi.spyOn(globalThis, "clearInterval");
    act(() => {
      store.getState().closeEntityControl();
    });
    expect(clearIntervalSpy).toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    clearIntervalSpy.mockRestore();
  });

  it("tears down WebRTC and falls back to snapshot on ICE failure after initial track", async () => {
    const client = new FakeHaClient();
    const { MockRTCPeerConnection, instances, trackStops } = createRtcConstructorMock();
    vi.stubGlobal("RTCPeerConnection", MockRTCPeerConnection);
    vi.stubGlobal("MediaStream", MockMediaStream);

    client.setCameraCapabilities("camera.front_porch", {
      snapshotUrl: "/demo/camera-porch.svg",
      streamTypes: ["webrtc", "snapshot"],
      negotiateWebRtc: vi.fn(async () => ({ answerSdp: "v=0" })),
    });

    const { container } = render(
      <CameraPreviewPanel
        entityId="camera.front_porch"
        label="Front Porch"
        haClient={client}
        playbackProbe={{
          RTCPeerConnection: MockRTCPeerConnection,
          createVideoElement: () => ({ canPlayType: () => "" }),
        }}
      />,
    );

    await flushPromises();
    act(() => {
      instances[0]?.emitTrack();
    });
    const videoEl = container.querySelector("video") as HTMLVideoElement;
    fireEvent(videoEl, new Event("playing"));
    expect(screen.getByText("WebRTC")).toBeInTheDocument();

    // ICE fails mid-stream -> immediate teardown and snapshot fallback
    act(() => {
      instances[0]?.emitIceState("failed");
    });
    await flushPromises();

    expect(instances[0]?.close).toHaveBeenCalledTimes(1);
    expect(trackStops[0]).toHaveBeenCalledTimes(1);
    expect(container.querySelector("video")).toBeNull();
    expect(screen.getByText("Snapshot")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: /Front Porch snapshot/i })).toHaveAttribute(
      "src",
      "/demo/camera-porch.svg",
    );
  });

  it("ignores stale in-flight getCameraCapabilities resolution after unmount", async () => {
    const client = new FakeHaClient();
    const { MockRTCPeerConnection, instances } = createRtcConstructorMock();
    vi.stubGlobal("RTCPeerConnection", MockRTCPeerConnection);

    let resolveCaps!: (caps: CameraCapabilities) => void;
    vi.spyOn(client, "getCameraCapabilities").mockImplementation(
      () =>
        new Promise<CameraCapabilities>((resolve) => {
          resolveCaps = resolve;
        }),
    );

    const { unmount } = render(
      <CameraPreviewPanel
        entityId="camera.front_porch"
        label="Front Porch"
        haClient={client}
        playbackProbe={{
          RTCPeerConnection: MockRTCPeerConnection,
          createVideoElement: () => ({ canPlayType: () => "" }),
        }}
      />,
    );

    unmount();
    await act(async () => {
      resolveCaps({
        snapshotUrl: "/demo/camera-porch.svg",
        streamTypes: ["webrtc", "snapshot"],
        negotiateWebRtc: vi.fn(async () => ({ answerSdp: "v=0" })),
      });
      await Promise.resolve();
    });

    expect(instances).toHaveLength(0);
  });

  it("ignores synchronous MJPEG onError fired during visibilitychange hidden teardown without falling back to Snapshot", async () => {
    const client = new FakeHaClient();
    client.setCameraCapabilities("camera.front_porch", {
      snapshotUrl: "  /demo/camera-porch.svg  ",
      streamTypes: ["mjpeg", "snapshot"],
      getStreamUrl: vi.fn(async () => "https://homeassistant.local/mjpeg"),
    });

    let visState = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visState,
    });

    render(
      <CameraPreviewPanel
        entityId="camera.front_porch"
        label="Front Porch"
        haClient={client}
      />,
    );

    await flushPromises();

    // Trimmed snapshotUrl and MJPEG img mounted
    expect(screen.getByRole("img", { name: /Front Porch snapshot/i })).toHaveAttribute(
      "src",
      "/demo/camera-porch.svg",
    );
    const mjpegImg = screen.getByRole("img", { name: /Front Porch live stream/i });
    expect(mjpegImg).toHaveAttribute("src", "https://homeassistant.local/mjpeg");

    // Synchronously dispatch visibilitychange=hidden and fire error on MJPEG <img> in the same turn
    visState = "hidden";
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
      fireEvent.error(mjpegImg);
    });
    await flushPromises();

    expect(screen.queryByText("Snapshot")).not.toBeInTheDocument();
    expect(screen.queryByText(/Connecting/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("img", { name: /Front Porch live stream/i })).not.toBeInTheDocument();
  });

  it("appends separate WebRTC tracks onto the existing MediaStream when event.streams is empty", async () => {
    const client = new FakeHaClient();
    const { MockRTCPeerConnection, instances } = createRtcConstructorMock();
    vi.stubGlobal("RTCPeerConnection", MockRTCPeerConnection);
    vi.stubGlobal("MediaStream", MockMediaStream);

    client.setCameraCapabilities("camera.front_porch", {
      snapshotUrl: "/demo/camera-porch.svg",
      streamTypes: ["webrtc", "snapshot"],
      negotiateWebRtc: vi.fn(async () => ({ answerSdp: "v=0" })),
    });

    const { container } = render(
      <CameraPreviewPanel
        entityId="camera.front_porch"
        label="Front Porch"
        haClient={client}
        playbackProbe={{
          RTCPeerConnection: MockRTCPeerConnection,
          createVideoElement: () => ({ canPlayType: () => "" }),
        }}
      />,
    );

    await flushPromises();
    const videoEl = container.querySelector("video") as HTMLVideoElement;
    const track1 = { stop: vi.fn() };
    const track2 = { stop: vi.fn() };

    act(() => {
      instances[0]?.ontrack?.({ streams: [], track: track1 });
    });
    const firstStream = videoEl.srcObject as unknown as MockMediaStream;
    expect(firstStream).toBeInstanceOf(MockMediaStream);
    expect(firstStream.getTracks()).toEqual([track1]);

    act(() => {
      instances[0]?.ontrack?.({ streams: [], track: track2 });
    });
    expect(videoEl.srcObject).toBe(firstStream);
    expect(firstStream.getTracks()).toEqual([track1, track2]);
  });
});
