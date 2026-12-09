import { describe, expect, it, vi } from "vitest";
import {
  ERR_CANNOT_CONNECT,
  ERR_INVALID_AUTH,
  ERR_INVALID_AUTH_CALLBACK,
  type Auth,
  type AuthData,
  type getAuthOptions,
} from "home-assistant-js-websocket";
import type { CallServiceParams, ConnectionStatus, HaEntityState } from "../contracts";
import {
  HA_ENHANCE_OAUTH_STORAGE_KEY,
  LiveHaClient,
  type LiveHaConnection,
  type LiveHaConnectionEvent,
  type LiveHaConnectionListener,
  type LiveHaTransport,
} from "./liveHaClient";

interface FakeConnHarness {
  conn: LiveHaConnection;
  emitEvent: (event: LiveHaConnectionEvent, eventData?: unknown) => void;
  closeCalls: number;
  sentMessages: Array<{ type: string; [key: string]: unknown }>;
  listenerCount: (event: LiveHaConnectionEvent) => number;
}

function createFakeConnection(options?: {
  onSendMessage?: (message: { type: string; [key: string]: unknown }) => Promise<unknown>;
}): FakeConnHarness {
  const listeners = new Map<LiveHaConnectionEvent, Set<LiveHaConnectionListener>>();
  const sentMessages: Array<{ type: string; [key: string]: unknown }> = [];
  let closeCalls = 0;

  const conn: LiveHaConnection = {
    addEventListener(eventType, callback) {
      let set = listeners.get(eventType);
      if (!set) {
        set = new Set();
        listeners.set(eventType, set);
      }
      set.add(callback);
    },
    removeEventListener(eventType, callback) {
      listeners.get(eventType)?.delete(callback);
    },
    close() {
      closeCalls += 1;
    },
    async sendMessagePromise<Result>(message: { type: string; [key: string]: unknown }) {
      sentMessages.push(message);
      if (options?.onSendMessage) {
        return (await options.onSendMessage(message)) as Result;
      }
      if (message.type === "auth/sign_path") {
        const rawPath = String(message.path ?? "");
        const expires = message.expires !== undefined ? `&expires=${String(message.expires)}` : "";
        return { path: `${rawPath}?authSig=test-sig${expires}` } as Result;
      }
      throw new Error(`Unexpected message type: ${message.type}`);
    },
  };

  return {
    conn,
    emitEvent(event, eventData) {
      for (const cb of [...(listeners.get(event) ?? [])]) {
        cb(conn, eventData);
      }
    },
    get closeCalls() {
      return closeCalls;
    },
    sentMessages,
    listenerCount(event) {
      return listeners.get(event)?.size ?? 0;
    },
  };
}

function makeLight(entityId: string, state: "on" | "off"): HaEntityState {
  return {
    entity_id: entityId,
    state,
    attributes: { friendly_name: "Test Light" },
  };
}

interface FakeTransportControl {
  transport: LiveHaTransport<{ hassUrl: string; token: string }, LiveHaConnection>;
  harness: FakeConnHarness;
  pushEntities: (states: Record<string, HaEntityState>) => void;
  getSubscribeCount: () => number;
  getUnsubscribeCount: () => number;
  getServiceCalls: () => Array<{
    domain: string;
    service: string;
    serviceData?: Record<string, unknown>;
    target?: CallServiceParams["target"];
  }>;
  authSpy: ReturnType<typeof vi.fn>;
  connectSpy: ReturnType<typeof vi.fn>;
}

function createFakeTransport(options?: {
  connectError?: unknown;
  initialEntities?: Record<string, HaEntityState>;
  resyncEntities?: Record<string, HaEntityState>;
  onSendMessage?: (message: { type: string; [key: string]: unknown }) => Promise<unknown>;
}): FakeTransportControl {
  const harness = createFakeConnection({ onSendMessage: options?.onSendMessage });
  let activeOnChange: ((states: Record<string, HaEntityState>) => void) | null = null;
  let subscribeCount = 0;
  let unsubscribeCount = 0;
  const serviceCalls: Array<{
    domain: string;
    service: string;
    serviceData?: Record<string, unknown>;
    target?: CallServiceParams["target"];
  }> = [];

  const authSpy = vi.fn((hassUrl: string, token: string) => ({ hassUrl, token }));
  const connectSpy = vi.fn(async () => {
    if (options?.connectError !== undefined) {
      throw options.connectError;
    }
    return harness.conn;
  });

  const transport: LiveHaTransport<{ hassUrl: string; token: string }, LiveHaConnection> = {
    createLongLivedTokenAuth: authSpy,
    createConnection: connectSpy,
    subscribeEntities(_conn, onChange) {
      subscribeCount += 1;
      activeOnChange = onChange;
      const snapshot =
        subscribeCount === 1
          ? options?.initialEntities
          : (options?.resyncEntities ?? options?.initialEntities);
      if (snapshot) {
        onChange(snapshot);
      }
      return () => {
        unsubscribeCount += 1;
        if (activeOnChange === onChange) {
          activeOnChange = null;
        }
      };
    },
    async callService(_conn, domain, service, serviceData, target) {
      serviceCalls.push({ domain, service, serviceData, target });
    },
  };

  return {
    transport,
    harness,
    pushEntities(states) {
      activeOnChange?.(states);
    },
    getSubscribeCount: () => subscribeCount,
    getUnsubscribeCount: () => unsubscribeCount,
    getServiceCalls: () => serviceCalls,
    authSpy,
    connectSpy,
  };
}

describe("LiveHaClient", () => {
  it("supports subscribing before connect, emits status transitions, and pushes cached snapshot to late subscribers", async () => {
    const initialEntities: Record<string, HaEntityState> = {
      "light.demo_living_ceiling": makeLight("light.demo_living_ceiling", "on"),
    };
    const ctrl = createFakeTransport({ initialEntities });
    const client = new LiveHaClient({
      hassUrl: "http://homeassistant.local:8123",
      token: "test-token",
      transport: ctrl.transport,
    });

    const statuses: ConnectionStatus[] = [];
    const entityUpdates: Array<Record<string, HaEntityState>> = [];
    client.subscribeConnection((status) => statuses.push(status));
    client.subscribeEntities((states) => entityUpdates.push(states));

    expect(client.getConnectionStatus()).toBe("disconnected");
    expect(entityUpdates).toHaveLength(0);

    await client.connect();

    expect(ctrl.authSpy).toHaveBeenCalledWith("http://homeassistant.local:8123", "test-token");
    expect(ctrl.connectSpy).toHaveBeenCalledWith({
      auth: { hassUrl: "http://homeassistant.local:8123", token: "test-token" },
    });
    expect(client.getConnectionStatus()).toBe("connected");
    expect(statuses).toEqual(["disconnected", "connecting", "connected"]);
    expect(entityUpdates).toEqual([initialEntities]);

    const lateUpdates: Array<Record<string, HaEntityState>> = [];
    client.subscribeEntities((states) => lateUpdates.push(states));
    expect(lateUpdates).toEqual([initialEntities]);
  });

  it("handles disconnect -> reconnecting, reconnect-error -> error, and ready -> resubscribe resync -> connected", async () => {
    const ctrl = createFakeTransport({
      initialEntities: {
        "light.demo_living_ceiling": makeLight("light.demo_living_ceiling", "off"),
      },
      resyncEntities: {
        "light.demo_living_ceiling": makeLight("light.demo_living_ceiling", "on"),
        "sensor.demo_room_temp": {
          entity_id: "sensor.demo_room_temp",
          state: "21.5",
          attributes: { unit_of_measurement: "°C" },
        },
      },
    });
    const client = new LiveHaClient({
      hassUrl: "http://192.0.2.10:8123",
      token: "test-token",
      transport: ctrl.transport,
    });

    const statuses: ConnectionStatus[] = [];
    const snapshots: Array<Record<string, HaEntityState>> = [];
    client.subscribeConnection((status) => statuses.push(status));
    client.subscribeEntities((states) => snapshots.push(states));

    await client.connect();
    expect(ctrl.getSubscribeCount()).toBe(1);
    expect(snapshots.at(-1)?.["light.demo_living_ceiling"]?.state).toBe("off");

    ctrl.harness.emitEvent("disconnected");
    expect(client.getConnectionStatus()).toBe("reconnecting");

    ctrl.harness.emitEvent("reconnect-error");
    expect(client.getConnectionStatus()).toBe("error");

    ctrl.harness.emitEvent("ready");
    expect(ctrl.getUnsubscribeCount()).toBe(1);
    expect(ctrl.getSubscribeCount()).toBe(2);
    expect(client.getConnectionStatus()).toBe("connected");
    expect(snapshots.at(-1)).toEqual({
      "light.demo_living_ceiling": makeLight("light.demo_living_ceiling", "on"),
      "sensor.demo_room_temp": {
        entity_id: "sensor.demo_room_temp",
        state: "21.5",
        attributes: { unit_of_measurement: "°C" },
      },
    });
    expect(statuses).toEqual([
      "disconnected",
      "connecting",
      "connected",
      "reconnecting",
      "error",
      "connected",
    ]);
  });

  it("emits error and rethrows Error when initial connection fails", async () => {
    const ctrl = createFakeTransport({ connectError: 1 });
    const client = new LiveHaClient({
      hassUrl: "http://homeassistant.local:8123",
      token: "bad-token",
      transport: ctrl.transport,
    });

    const statuses: ConnectionStatus[] = [];
    client.subscribeConnection((status) => statuses.push(status));

    await expect(client.connect()).rejects.toBeInstanceOf(Error);
    expect(client.getConnectionStatus()).toBe("error");
    expect(statuses).toEqual(["disconnected", "connecting", "error"]);
  });

  it("forwards callService when connected and rejects when disconnected", async () => {
    const ctrl = createFakeTransport();
    const client = new LiveHaClient({
      hassUrl: "http://homeassistant.local:8123",
      token: "test-token",
      transport: ctrl.transport,
    });

    await expect(
      client.callService({
        domain: "light",
        service: "toggle",
        target: { entity_id: "light.demo_living_ceiling" },
      }),
    ).rejects.toThrow(/not connected/i);

    await client.connect();
    await client.callService({
      domain: "climate",
      service: "set_temperature",
      serviceData: { temperature: 22 },
      target: { entity_id: "climate.demo_living_ac" },
    });

    expect(ctrl.getServiceCalls()).toEqual([
      {
        domain: "climate",
        service: "set_temperature",
        serviceData: { temperature: 22 },
        target: { entity_id: "climate.demo_living_ac" },
      },
    ]);

    const failingCtrl = createFakeTransport();
    failingCtrl.transport.callService = async () => {
      throw { code: "home_assistant_error", message: "Entity unavailable" };
    };
    const failingClient = new LiveHaClient({
      hassUrl: "http://homeassistant.local:8123",
      token: "test-token",
      transport: failingCtrl.transport,
    });
    await failingClient.connect();
    const serviceCallPromise = failingClient.callService({
      domain: "light",
      service: "toggle",
      target: { entity_id: "light.demo_living_ceiling" },
    });
    await expect(serviceCallPromise).rejects.toBeInstanceOf(Error);
    await expect(serviceCallPromise).rejects.toThrow("Entity unavailable");
  });

  it("resolves camera capabilities from entity_picture or camera_proxy fallback and signs paths over WS", async () => {
    const ctrl = createFakeTransport({
      initialEntities: {
        "camera.demo_front_porch": {
          entity_id: "camera.demo_front_porch",
          state: "idle",
          attributes: { entity_picture: "/api/camera_proxy/camera.demo_front_porch?token=abc" },
        },
        "camera.demo_side_gate": {
          entity_id: "camera.demo_side_gate",
          state: "idle",
          attributes: { entity_picture: "   " },
        },
      },
    });
    const client = new LiveHaClient({
      hassUrl: "http://homeassistant.local:8123",
      token: "test-token",
      transport: ctrl.transport,
    });

    await expect(client.signPath("/api/camera_proxy/camera.demo_front_porch")).rejects.toThrow(
      /not connected/i,
    );

    await client.connect();

    await expect(client.getCameraCapabilities("camera.demo_front_porch")).resolves.toEqual({
      snapshotUrl: "http://homeassistant.local:8123/api/camera_proxy/camera.demo_front_porch?token=abc",
      streamTypes: ["snapshot"],
    });
    await expect(client.getCameraCapabilities("camera.demo_side_gate")).resolves.toEqual({
      snapshotUrl: "http://homeassistant.local:8123/api/camera_proxy/camera.demo_side_gate",
      streamTypes: ["snapshot"],
    });
    await expect(client.getCameraCapabilities("camera.demo_unknown")).resolves.toEqual({
      snapshotUrl: "http://homeassistant.local:8123/api/camera_proxy/camera.demo_unknown",
      streamTypes: ["snapshot"],
    });

    await expect(client.signPath("/api/ha_enhance/config", 60)).resolves.toBe(
      "/api/ha_enhance/config?authSig=test-sig&expires=60",
    );
    await expect(client.signPath("/api/ha_enhance/config")).resolves.toBe(
      "/api/ha_enhance/config?authSig=test-sig",
    );
    expect(ctrl.harness.sentMessages).toEqual([
      { type: "auth/sign_path", path: "/api/ha_enhance/config", expires: 60 },
      { type: "auth/sign_path", path: "/api/ha_enhance/config" },
    ]);
  });

  it("attaches access_token to snapshotUrl and exposes mjpeg stream when access_token is present", async () => {
    const ctrl = createFakeTransport({
      initialEntities: {
        "camera.demo_driveway": {
          entity_id: "camera.demo_driveway",
          state: "idle",
          attributes: {
            access_token: "cam token/1",
          },
        },
        "camera.demo_garage": {
          entity_id: "camera.demo_garage",
          state: "idle",
          attributes: {
            entity_picture: "/api/camera_proxy/camera.demo_garage?width=640",
            access_token: "tok-garage",
          },
        },
        "camera.demo_already_signed": {
          entity_id: "camera.demo_already_signed",
          state: "idle",
          attributes: {
            entity_picture: "/api/camera_proxy/camera.demo_already_signed?token=existing",
            access_token: "tok-other",
          },
        },
      },
    });
    const client = new LiveHaClient({
      hassUrl: "http://homeassistant.local:8123",
      token: "test-token",
      transport: ctrl.transport,
    });
    await client.connect();

    const drivewayCaps = await client.getCameraCapabilities("camera.demo_driveway");
    expect(drivewayCaps.snapshotUrl).toBe(
      "http://homeassistant.local:8123/api/camera_proxy/camera.demo_driveway?token=cam%20token%2F1",
    );
    expect(drivewayCaps.streamTypes).toEqual(["mjpeg", "snapshot"]);
    expect(drivewayCaps.negotiateWebRtc).toBeUndefined();
    await expect(drivewayCaps.getStreamUrl?.("mjpeg")).resolves.toBe(
      "http://homeassistant.local:8123/api/camera_proxy_stream/camera.demo_driveway?token=cam%20token%2F1",
    );

    const garageCaps = await client.getCameraCapabilities("camera.demo_garage");
    expect(garageCaps.snapshotUrl).toBe(
      "http://homeassistant.local:8123/api/camera_proxy/camera.demo_garage?width=640&token=tok-garage",
    );
    expect(garageCaps.streamTypes).toEqual(["mjpeg", "snapshot"]);

    const existingCaps = await client.getCameraCapabilities("camera.demo_already_signed");
    expect(existingCaps.snapshotUrl).toBe(
      "http://homeassistant.local:8123/api/camera_proxy/camera.demo_already_signed?token=existing",
    );
    expect(existingCaps.streamTypes).toEqual(["mjpeg", "snapshot"]);
  });

  it("advertises hls when supported_features & 2 or frontend_stream_type === hls and resolves camera/stream URL", async () => {
    const ctrl = createFakeTransport({
      initialEntities: {
        "camera.demo_hls_feature": {
          entity_id: "camera.demo_hls_feature",
          state: "streaming",
          attributes: {
            supported_features: 2,
            access_token: "hls-tok",
          },
        },
        "camera.demo_hls_attr": {
          entity_id: "camera.demo_hls_attr",
          state: "idle",
          attributes: {
            frontend_stream_type: "hls",
          },
        },
      },
      onSendMessage: async (message) => {
        if (message.type === "camera/stream") {
          return { url: `/api/hls/stream-${String(message.entity_id)}/playlist.m3u8` };
        }
        if (message.type === "auth/sign_path") {
          return { path: `${String(message.path)}?authSig=mjpeg-sig` };
        }
        throw new Error(`Unexpected message type: ${message.type}`);
      },
    });
    const client = new LiveHaClient({
      hassUrl: "http://homeassistant.local:8123",
      token: "test-token",
      transport: ctrl.transport,
    });
    await client.connect();

    const featureCaps = await client.getCameraCapabilities("camera.demo_hls_feature");
    expect(featureCaps.streamTypes).toEqual(["hls", "mjpeg", "snapshot"]);
    await expect(featureCaps.getStreamUrl?.("hls")).resolves.toBe(
      "http://homeassistant.local:8123/api/hls/stream-camera.demo_hls_feature/playlist.m3u8",
    );
    await expect(featureCaps.getStreamUrl?.("mjpeg")).resolves.toBe(
      "http://homeassistant.local:8123/api/camera_proxy_stream/camera.demo_hls_feature?token=hls-tok",
    );

    const attrCaps = await client.getCameraCapabilities("camera.demo_hls_attr");
    expect(attrCaps.streamTypes).toEqual(["hls", "mjpeg", "snapshot"]);
    await expect(attrCaps.getStreamUrl?.("hls")).resolves.toBe(
      "http://homeassistant.local:8123/api/hls/stream-camera.demo_hls_attr/playlist.m3u8",
    );
    // Without access_token while connected, mjpeg falls back to signPath
    await expect(attrCaps.getStreamUrl?.("mjpeg")).resolves.toBe(
      "http://homeassistant.local:8123/api/camera_proxy_stream/camera.demo_hls_attr?authSig=mjpeg-sig",
    );

    expect(ctrl.harness.sentMessages).toEqual([
      { type: "camera/stream", entity_id: "camera.demo_hls_feature", format: "hls" },
      { type: "camera/stream", entity_id: "camera.demo_hls_attr", format: "hls" },
      { type: "auth/sign_path", path: "/api/camera_proxy_stream/camera.demo_hls_attr" },
    ]);
  });

  it("omits webrtc and negotiateWebRtc when frontend_stream_type === webrtc, falling back cleanly to hls -> mjpeg -> snapshot", async () => {
    const ctrl = createFakeTransport({
      initialEntities: {
        "camera.demo_webrtc_hls": {
          entity_id: "camera.demo_webrtc_hls",
          state: "streaming",
          attributes: {
            frontend_stream_type: "webrtc",
            supported_features: 2,
            access_token: "rtc-tok",
          },
        },
        "camera.demo_webrtc_mjpeg": {
          entity_id: "camera.demo_webrtc_mjpeg",
          state: "idle",
          attributes: {
            frontend_stream_type: "webrtc",
            access_token: "mjpeg-tok",
          },
        },
        "camera.demo_webrtc_snapshot": {
          entity_id: "camera.demo_webrtc_snapshot",
          state: "idle",
          attributes: {
            frontend_stream_type: "webrtc",
          },
        },
      },
    });
    const client = new LiveHaClient({
      hassUrl: "http://homeassistant.local:8123",
      token: "test-token",
      transport: ctrl.transport,
    });
    await client.connect();

    const hlsCaps = await client.getCameraCapabilities("camera.demo_webrtc_hls");
    expect(hlsCaps.streamTypes).not.toContain("webrtc");
    expect(hlsCaps.streamTypes).toEqual(["hls", "mjpeg", "snapshot"]);
    expect(hlsCaps.negotiateWebRtc).toBeUndefined();

    const mjpegCaps = await client.getCameraCapabilities("camera.demo_webrtc_mjpeg");
    expect(mjpegCaps.streamTypes).not.toContain("webrtc");
    expect(mjpegCaps.streamTypes).toEqual(["mjpeg", "snapshot"]);
    expect(mjpegCaps.negotiateWebRtc).toBeUndefined();

    const snapCaps = await client.getCameraCapabilities("camera.demo_webrtc_snapshot");
    expect(snapCaps.streamTypes).not.toContain("webrtc");
    expect(snapCaps.streamTypes).toEqual(["snapshot"]);
    expect(snapCaps.negotiateWebRtc).toBeUndefined();
  });

  it("throws clean Errors when getStreamUrl is invoked while disconnected or on invalid WS response", async () => {
    const ctrl = createFakeTransport({
      initialEntities: {
        "camera.demo_cam": {
          entity_id: "camera.demo_cam",
          state: "idle",
          attributes: {
            frontend_stream_type: "hls",
            supported_features: 2,
          },
        },
      },
      onSendMessage: async () => ({ url: "" }),
    });
    const client = new LiveHaClient({
      hassUrl: "http://homeassistant.local:8123",
      token: "test-token",
      transport: ctrl.transport,
    });
    await client.connect();

    const caps = await client.getCameraCapabilities("camera.demo_cam");
    expect(caps.negotiateWebRtc).toBeUndefined();

    // Invalid HLS response while connected throws cleanly
    await expect(caps.getStreamUrl?.("hls")).rejects.toThrow(/camera\/stream/i);

    // After disconnect, WS-dependent stream methods throw cleanly
    await client.disconnect();
    await expect(client.signPath("/api/camera_proxy/camera.demo_cam")).rejects.toThrow(
      /not connected/i,
    );
    await expect(caps.getStreamUrl?.("hls")).rejects.toThrow(/not connected/i);
    await expect(caps.getStreamUrl?.("mjpeg")).rejects.toThrow(/not connected/i);
  });

  it("cleans up subscriptions, connection listeners, cached state, and closes socket on disconnect", async () => {
    const ctrl = createFakeTransport({
      initialEntities: {
        "light.demo_living_ceiling": makeLight("light.demo_living_ceiling", "on"),
      },
    });
    const client = new LiveHaClient({
      hassUrl: "http://homeassistant.local:8123",
      token: "test-token",
      transport: ctrl.transport,
    });

    await client.connect();
    expect(ctrl.harness.listenerCount("disconnected")).toBe(1);
    expect(ctrl.harness.listenerCount("ready")).toBe(1);
    expect(ctrl.harness.listenerCount("reconnect-error")).toBe(1);

    await client.disconnect();

    expect(ctrl.getUnsubscribeCount()).toBe(1);
    expect(ctrl.harness.listenerCount("disconnected")).toBe(0);
    expect(ctrl.harness.listenerCount("ready")).toBe(0);
    expect(ctrl.harness.listenerCount("reconnect-error")).toBe(0);
    expect(ctrl.harness.closeCalls).toBe(1);
    expect(client.getConnectionStatus()).toBe("disconnected");

    // Subsequent late entity push from a stale subscription should be ignored
    ctrl.pushEntities({
      "light.demo_living_ceiling": makeLight("light.demo_living_ceiling", "off"),
    });
    await expect(client.getCameraCapabilities("camera.demo_front_porch")).resolves.toEqual({
      snapshotUrl: "http://homeassistant.local:8123/api/camera_proxy/camera.demo_front_porch",
      streamTypes: ["snapshot"],
    });
  });

  it("closes a slow in-flight socket if disconnect() runs before createConnection resolves", async () => {
    const harness = createFakeConnection();
    let resolveSocket: ((conn: LiveHaConnection) => void) | null = null;
    const transport: LiveHaTransport<{ hassUrl: string; token: string }, LiveHaConnection> = {
      createLongLivedTokenAuth: (hassUrl, token) => ({ hassUrl, token }),
      createConnection: () =>
        new Promise<LiveHaConnection>((resolve) => {
          resolveSocket = resolve;
        }),
      subscribeEntities: () => () => undefined,
      callService: async () => undefined,
    };

    const client = new LiveHaClient({
      hassUrl: "http://homeassistant.local:8123",
      token: "test-token",
      transport,
    });

    const connectPromise = client.connect();
    expect(client.getConnectionStatus()).toBe("connecting");

    await client.disconnect();
    expect(client.getConnectionStatus()).toBe("disconnected");

    resolveSocket!(harness.conn);
    await connectPromise;

    expect(harness.closeCalls).toBe(1);
    expect(client.getConnectionStatus()).toBe("disconnected");
  });
});

function createMemoryStorage(initial?: Record<string, string>): Storage {
  const map = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key) {
      return map.get(key) ?? null;
    },
    key(index) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key) {
      map.delete(key);
    },
    setItem(key, value) {
      map.set(key, value);
    },
  };
}

function makeFakeOAuthAuth(overrides?: Partial<Auth> & { data?: AuthData }): Auth {
  const data: AuthData = overrides?.data ?? {
    hassUrl: "http://homeassistant.local:8123",
    clientId: "http://homeassistant.local:8123/",
    expires: Date.now() + 300_000,
    refresh_token: "rt-initial-1",
    access_token: "at-initial-1",
    expires_in: 300,
  };
  return {
    data,
    get wsUrl() {
      return `ws${data.hassUrl.slice(4)}/api/websocket`;
    },
    get accessToken() {
      return data.access_token;
    },
    get expired() {
      return Date.now() > data.expires;
    },
    refreshAccessToken:
      overrides?.refreshAccessToken ??
      vi.fn(async () => {
        data.access_token = "at-refreshed-2";
        data.expires = Date.now() + 300_000;
      }),
    revoke: overrides?.revoke ?? vi.fn(async () => undefined),
  } as unknown as Auth;
}

describe("LiveHaClient OAuth2 mode", () => {
  it("persists and reloads valid AuthData via localStorage, rejects corrupt entries, and guards SecurityError", async () => {
    const validData: AuthData = {
      hassUrl: "http://homeassistant.local:8123",
      clientId: "http://homeassistant.local:8123/",
      expires: Date.now() + 60_000,
      refresh_token: "rt-saved-1",
      access_token: "at-saved-1",
      expires_in: 300,
    };

    const storage = createMemoryStorage({
      [HA_ENHANCE_OAUTH_STORAGE_KEY]: JSON.stringify(validData),
    });

    const getAuthSpy = vi.fn(async (opts: getAuthOptions) => {
      const loaded = await opts.loadTokens?.();
      expect(loaded).toEqual(validData);
      return makeFakeOAuthAuth({ data: loaded! });
    });

    const harness = createFakeConnection();
    const client = new LiveHaClient<Auth, LiveHaConnection>({
      hassUrl: "http://homeassistant.local:8123",
      authMode: "oauth",
      storage,
      transport: {
        createLongLivedTokenAuth: vi.fn(),
        getAuth: getAuthSpy,
        createConnection: vi.fn(async () => harness.conn),
        subscribeEntities: () => () => undefined,
        callService: async () => undefined,
      },
    });

    const [t1, t2] = await Promise.all([client.getAccessToken(), client.getAccessToken()]);
    expect(t1).toBe("at-saved-1");
    expect(t2).toBe("at-saved-1");
    expect(getAuthSpy).toHaveBeenCalledTimes(1);

    // Corrupt JSON / missing fields must yield null from loadTokens
    const corruptStorage = createMemoryStorage({
      [HA_ENHANCE_OAUTH_STORAGE_KEY]: JSON.stringify({
        hassUrl: "http://homeassistant.local:8123",
        access_token: "only-access",
        expires: Number.NaN,
      }),
    });
    const getAuthCorruptSpy = vi.fn(async (opts: getAuthOptions) => {
      const loaded = await opts.loadTokens?.();
      expect(loaded).toBeNull();
      opts.saveTokens?.(validData);
      return makeFakeOAuthAuth({ data: validData });
    });
    const corruptClient = new LiveHaClient<Auth, LiveHaConnection>({
      hassUrl: "http://homeassistant.local:8123",
      authMode: "oauth",
      storage: corruptStorage,
      transport: {
        createLongLivedTokenAuth: vi.fn(),
        getAuth: getAuthCorruptSpy,
        createConnection: vi.fn(async () => harness.conn),
        subscribeEntities: () => () => undefined,
        callService: async () => undefined,
      },
    });
    await expect(corruptClient.getAccessToken()).resolves.toBe("at-saved-1");
    expect(JSON.parse(corruptStorage.getItem(HA_ENHANCE_OAUTH_STORAGE_KEY)!)).toEqual(validData);

    // Throwing Storage (SecurityError) must not crash loadTokens/saveTokens
    const throwingStorage: Storage = {
      length: 0,
      clear: () => {
        throw new DOMException("Blocked", "SecurityError");
      },
      getItem: () => {
        throw new DOMException("Blocked", "SecurityError");
      },
      key: () => null,
      removeItem: () => {
        throw new DOMException("Blocked", "SecurityError");
      },
      setItem: () => {
        throw new DOMException("Blocked", "SecurityError");
      },
    };
    const throwingClient = new LiveHaClient<Auth, LiveHaConnection>({
      hassUrl: "http://homeassistant.local:8123",
      authMode: "oauth",
      storage: throwingStorage,
      transport: {
        createLongLivedTokenAuth: vi.fn(),
        getAuth: vi.fn(async (opts) => {
          expect(await opts.loadTokens?.()).toBeNull();
          opts.saveTokens?.(validData);
          return makeFakeOAuthAuth({ data: validData });
        }),
        createConnection: vi.fn(async () => harness.conn),
        subscribeEntities: () => () => undefined,
        callService: async () => undefined,
      },
    });
    await expect(throwingClient.getAccessToken()).resolves.toBe("at-saved-1");
  });

  it("strips auth_callback, code, and state in finally while preserving unrelated query params and hash", async () => {
    const originalHref = window.location.href;
    const replaceSpy = vi.spyOn(window.history, "replaceState");

    window.history.replaceState(
      null,
      "",
      "/ha-enhance/?floor=ground&auth_callback=1&code=abc123&state=xyz&view=2d#cam",
    );

    try {
      const client = new LiveHaClient<Auth, LiveHaConnection>({
        hassUrl: "http://homeassistant.local:8123",
        authMode: "oauth",
        storage: createMemoryStorage(),
        transport: {
          createLongLivedTokenAuth: vi.fn(),
          getAuth: vi.fn(async () => {
            throw ERR_INVALID_AUTH_CALLBACK;
          }),
          createConnection: vi.fn(),
          subscribeEntities: () => () => undefined,
          callService: async () => undefined,
        },
      });

      await expect(client.getAccessToken()).rejects.toThrow(/callback/i);
      expect(window.location.search).toBe("?floor=ground&view=2d");
      expect(window.location.hash).toBe("#cam");
      expect(replaceSpy).toHaveBeenCalled();
    } finally {
      window.history.replaceState(null, "", originalHref);
      replaceSpy.mockRestore();
    }
  });

  it("refreshes expired/forceRefresh tokens, deduplicates refresh, and clears tokens ONLY on ERR_INVALID_AUTH/ERR_INVALID_AUTH_CALLBACK", async () => {
    const expiredData: AuthData = {
      hassUrl: "http://homeassistant.local:8123",
      clientId: "http://homeassistant.local:8123/",
      expires: Date.now() - 5_000,
      refresh_token: "rt-1",
      access_token: "at-expired",
      expires_in: 300,
    };

    const storage = createMemoryStorage({
      [HA_ENHANCE_OAUTH_STORAGE_KEY]: JSON.stringify(expiredData),
    });

    const refreshSpy = vi.fn(async () => {
      expiredData.access_token = "at-fresh-2";
      expiredData.expires = Date.now() + 300_000;
    });
    const fakeAuth = makeFakeOAuthAuth({
      data: expiredData,
      refreshAccessToken: refreshSpy,
    });

    const harness = createFakeConnection();
    const getAuthSpy = vi.fn(async () => fakeAuth);
    const client = new LiveHaClient<Auth, LiveHaConnection>({
      hassUrl: "http://homeassistant.local:8123",
      authMode: "oauth",
      storage,
      transport: {
        createLongLivedTokenAuth: vi.fn(),
        getAuth: getAuthSpy,
        createConnection: vi.fn(async () => harness.conn),
        subscribeEntities: () => () => undefined,
        callService: async () => undefined,
      },
    });

    const [t1, t2] = await Promise.all([client.getAccessToken(), client.getAccessToken()]);
    expect(t1).toBe("at-fresh-2");
    expect(t2).toBe("at-fresh-2");
    expect(refreshSpy).toHaveBeenCalledTimes(1);

    // Transient error during forceRefresh MUST NOT clear stored tokens
    refreshSpy.mockRejectedValueOnce(new Error("502 Bad Gateway"));
    await expect(client.getAccessToken({ forceRefresh: true })).rejects.toThrow("502 Bad Gateway");
    expect(storage.getItem(HA_ENHANCE_OAUTH_STORAGE_KEY)).not.toBeNull();

    // Transient ERR_CANNOT_CONNECT during connect() MUST NOT clear stored tokens
    const transientConnectClient = new LiveHaClient<Auth, LiveHaConnection>({
      hassUrl: "http://homeassistant.local:8123",
      authMode: "oauth",
      storage,
      transport: {
        createLongLivedTokenAuth: vi.fn(),
        getAuth: getAuthSpy,
        createConnection: vi.fn(async () => {
          throw ERR_CANNOT_CONNECT;
        }),
        subscribeEntities: () => () => undefined,
        callService: async () => undefined,
      },
    });
    await expect(transientConnectClient.connect()).rejects.toThrow(/Cannot connect/i);
    expect(storage.getItem(HA_ENHANCE_OAUTH_STORAGE_KEY)).not.toBeNull();

    // ERR_INVALID_AUTH during connect() MUST clear stored tokens
    const invalidAuthClient = new LiveHaClient<Auth, LiveHaConnection>({
      hassUrl: "http://homeassistant.local:8123",
      authMode: "oauth",
      storage,
      transport: {
        createLongLivedTokenAuth: vi.fn(),
        getAuth: getAuthSpy,
        createConnection: vi.fn(async () => {
          throw ERR_INVALID_AUTH;
        }),
        subscribeEntities: () => () => undefined,
        callService: async () => undefined,
      },
    });
    await expect(invalidAuthClient.connect()).rejects.toThrow(/Invalid Home Assistant/i);
    expect(storage.getItem(HA_ENHANCE_OAUTH_STORAGE_KEY)).toBeNull();
  });

  it("connects in oauth mode using getAuth without calling createLongLivedTokenAuth and preserves tokens on transient reconnect-error", async () => {
    const storage = createMemoryStorage({
      [HA_ENHANCE_OAUTH_STORAGE_KEY]: JSON.stringify({
        hassUrl: "http://homeassistant.local:8123",
        clientId: "http://homeassistant.local:8123/",
        expires: Date.now() + 300_000,
        refresh_token: "rt-1",
        access_token: "at-1",
        expires_in: 300,
      }),
    });
    const fakeAuth = makeFakeOAuthAuth();
    const harness = createFakeConnection();
    const createLlatSpy = vi.fn();
    const createConnSpy = vi.fn(async () => harness.conn);
    const getAuthSpy = vi.fn(async () => fakeAuth);

    const client = new LiveHaClient<Auth, LiveHaConnection>({
      hassUrl: "http://homeassistant.local:8123",
      authMode: "oauth",
      storage,
      transport: {
        createLongLivedTokenAuth: createLlatSpy,
        getAuth: getAuthSpy,
        createConnection: createConnSpy,
        subscribeEntities: () => () => undefined,
        callService: async () => undefined,
      },
    });

    await client.connect();
    expect(createLlatSpy).not.toHaveBeenCalled();
    expect(getAuthSpy).toHaveBeenCalledTimes(1);
    expect(createConnSpy).toHaveBeenCalledWith({ auth: fakeAuth });
    expect(client.getConnectionStatus()).toBe("connected");

    // Transient reconnect-error must keep tokens
    harness.emitEvent("reconnect-error", ERR_CANNOT_CONNECT);
    expect(storage.getItem(HA_ENHANCE_OAUTH_STORAGE_KEY)).not.toBeNull();

    // Invalid auth reconnect-error clears tokens
    harness.emitEvent("reconnect-error", ERR_INVALID_AUTH);
    expect(storage.getItem(HA_ENHANCE_OAUTH_STORAGE_KEY)).toBeNull();
  });

  it("awaits in-flight forced refresh for concurrent getAccessToken() callers instead of returning stale token", async () => {
    const authData: AuthData = {
      hassUrl: "http://homeassistant.local:8123",
      clientId: "http://homeassistant.local:8123/",
      expires: Date.now() + 300_000,
      refresh_token: "rt-1",
      access_token: "stale-tok",
      expires_in: 300,
    };

    let refreshCount = 0;
    let resolveRefresh!: () => void;
    const fakeAuth = makeFakeOAuthAuth({
      data: authData,
      refreshAccessToken: vi.fn(() => {
        refreshCount += 1;
        return new Promise<void>((resolve) => {
          resolveRefresh = () => {
            authData.access_token = "fresh-tok";
            authData.expires = Date.now() + 300_000;
            resolve();
          };
        });
      }),
    });

    const harness = createFakeConnection();
    const client = new LiveHaClient<Auth, LiveHaConnection>({
      hassUrl: "http://homeassistant.local:8123",
      authMode: "oauth",
      storage: createMemoryStorage(),
      transport: {
        createLongLivedTokenAuth: vi.fn(),
        getAuth: vi.fn(async () => fakeAuth),
        createConnection: vi.fn(async () => harness.conn),
        subscribeEntities: () => () => undefined,
        callService: async () => undefined,
      },
    });

    // Prime oauthAuth with expired: false and accessToken: "stale-tok"
    await expect(client.getAccessToken()).resolves.toBe("stale-tok");
    expect(fakeAuth.expired).toBe(false);

    const concurrentPromise = Promise.all([
      client.getAccessToken({ forceRefresh: true }),
      client.getAccessToken(),
    ]);

    await vi.waitFor(() => {
      expect(refreshCount).toBe(1);
    });
    resolveRefresh();

    const [forcedTok, concurrentTok] = await concurrentPromise;
    expect(refreshCount).toBe(1);
    expect(forcedTok).toBe("fresh-tok");
    expect(concurrentTok).toBe("fresh-tok");
  });

  it("aborts connect() before createConnection when disconnect() runs while getAuth() is pending", async () => {
    let resolveGetAuth!: (auth: Auth) => void;
    const fakeAuth = makeFakeOAuthAuth();
    const createConnectionSpy = vi.fn();

    const client = new LiveHaClient<Auth, LiveHaConnection>({
      hassUrl: "http://homeassistant.local:8123",
      authMode: "oauth",
      storage: createMemoryStorage(),
      transport: {
        createLongLivedTokenAuth: vi.fn(),
        getAuth: vi.fn(
          () =>
            new Promise<Auth>((resolve) => {
              resolveGetAuth = resolve;
            }),
        ),
        createConnection: createConnectionSpy,
        subscribeEntities: () => () => undefined,
        callService: async () => undefined,
      },
    });

    const connectPromise = client.connect();
    expect(client.getConnectionStatus()).toBe("connecting");

    await client.disconnect();
    expect(client.getConnectionStatus()).toBe("disconnected");

    resolveGetAuth(fakeAuth);
    await connectPromise;

    expect(createConnectionSpy).toHaveBeenCalledTimes(0);
    expect(client.getConnectionStatus()).toBe("disconnected");
  });
});
