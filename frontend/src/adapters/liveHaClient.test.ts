import { describe, expect, it, vi } from "vitest";
import type { CallServiceParams, ConnectionStatus, HaEntityState } from "../contracts";
import {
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

function createFakeConnection(): FakeConnHarness {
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
}): FakeTransportControl {
  const harness = createFakeConnection();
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
