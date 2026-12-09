import { describe, expect, it, vi } from "vitest";
import { FakeHaClient } from "./fakeHaClient";
import type { HaEntityState } from "../contracts";

function makeLight(entityId: string, state: "on" | "off" = "off"): HaEntityState {
  return {
    entity_id: entityId,
    state,
    attributes: { friendly_name: "Demo Light", brightness: state === "on" ? 200 : 0 },
  };
}

describe("FakeHaClient", () => {
  it("notifies entity subscribers on initial subscribe, injectStates, and setEntityState", () => {
    const client = new FakeHaClient({
      "light.demo_living_ceiling": makeLight("light.demo_living_ceiling", "off"),
    });

    const listener = vi.fn();
    const unsubscribe = client.subscribeEntities(listener);

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenLastCalledWith(
      expect.objectContaining({
        "light.demo_living_ceiling": expect.objectContaining({ state: "off" }),
      }),
    );

    client.setEntityState(
      "light.demo_living_ceiling",
      makeLight("light.demo_living_ceiling", "on"),
    );
    expect(listener).toHaveBeenCalledTimes(2);
    expect(listener.mock.calls[1]?.[0]["light.demo_living_ceiling"]?.state).toBe("on");

    client.injectStates({
      "light.demo_kitchen_island": makeLight("light.demo_kitchen_island", "on"),
    });
    expect(listener).toHaveBeenCalledTimes(3);
    expect(listener.mock.calls[2]?.[0]["light.demo_kitchen_island"]?.state).toBe("on");

    unsubscribe();
    client.setEntityState(
      "light.demo_living_ceiling",
      makeLight("light.demo_living_ceiling", "off"),
    );
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it("auto-applies light service calls and records / clears service call history", async () => {
    const client = new FakeHaClient({
      "light.demo_living_ceiling": makeLight("light.demo_living_ceiling", "off"),
    });

    const updates: Array<Record<string, HaEntityState>> = [];
    client.subscribeEntities((states) => updates.push(states));

    await client.callService({
      domain: "light",
      service: "toggle",
      target: { entity_id: "light.demo_living_ceiling" },
    });

    expect(updates.at(-1)?.["light.demo_living_ceiling"]?.state).toBe("on");
    expect(client.getServiceCalls()).toEqual([
      {
        domain: "light",
        service: "toggle",
        target: { entity_id: "light.demo_living_ceiling" },
      },
    ]);

    await client.callService({
      domain: "light",
      service: "turn_off",
      target: { entity_id: "light.demo_living_ceiling" },
    });
    expect(updates.at(-1)?.["light.demo_living_ceiling"]?.state).toBe("off");

    client.clearServiceCalls();
    expect(client.getServiceCalls()).toEqual([]);
  });

  it("supports deferred service call mode with manual resolve, reject, and timeout controls", async () => {
    const client = new FakeHaClient({
      "light.demo_living_ceiling": makeLight("light.demo_living_ceiling", "off"),
    });
    client.setDeferredServiceCalls(true);

    let resolved = false;
    const p1 = client
      .callService({
        domain: "light",
        service: "toggle",
        target: { entity_id: "light.demo_living_ceiling" },
      })
      .then(() => {
        resolved = true;
      });

    await Promise.resolve();
    expect(resolved).toBe(false);
    expect(client.getStates()["light.demo_living_ceiling"]?.state).toBe("off");
    expect(client.getPendingServiceCalls()).toHaveLength(1);

    client.getPendingServiceCalls()[0]?.resolve();
    await p1;
    expect(resolved).toBe(true);
    expect(client.getStates()["light.demo_living_ceiling"]?.state).toBe("on");
    expect(client.getPendingServiceCalls()).toHaveLength(0);

    const p2 = client.callService({
      domain: "light",
      service: "turn_off",
      target: { entity_id: "light.demo_living_ceiling" },
    });
    client.getPendingServiceCalls()[0]?.reject(new Error("HA service failed"));
    await expect(p2).rejects.toThrow("HA service failed");
    expect(client.getStates()["light.demo_living_ceiling"]?.state).toBe("on");

    const p3 = client.callService({
      domain: "light",
      service: "turn_off",
      target: { entity_id: "light.demo_living_ceiling" },
    });
    client.getPendingServiceCalls()[0]?.timeout();
    await expect(p3).rejects.toThrow(/timed out/i);
  });

  it("emits connection lifecycle events across connect, simulateDisconnect, simulateReconnect, and disconnect", async () => {
    const client = new FakeHaClient();
    const statuses: string[] = [];
    client.subscribeConnection((status) => statuses.push(status));

    expect(client.getConnectionStatus()).toBe("disconnected");

    await client.connect();
    expect(client.getConnectionStatus()).toBe("connected");

    client.simulateDisconnect();
    expect(client.getConnectionStatus()).toBe("disconnected");

    client.emitConnectionStatus("reconnecting");
    expect(client.getConnectionStatus()).toBe("reconnecting");

    client.simulateReconnect();
    expect(client.getConnectionStatus()).toBe("connected");

    await client.disconnect();
    expect(client.getConnectionStatus()).toBe("disconnected");
    expect(statuses).toEqual([
      "disconnected",
      "connected",
      "disconnected",
      "reconnecting",
      "connected",
      "disconnected",
    ]);
  });

  it("returns stubbed camera capabilities", async () => {
    const client = new FakeHaClient();
    const negotiateWebRtc = vi.fn(async () => ({ answerSdp: "v=0" }));
    client.setCameraCapabilities("camera.demo_front_porch", {
      snapshotUrl: "/demo/camera-porch.svg",
      streamTypes: ["webrtc", "snapshot"],
      getStreamUrl: async (type) => `/demo/stream/${type}`,
      negotiateWebRtc,
      snapshotRefreshMs: 2500,
    });

    const caps = await client.getCameraCapabilities("camera.demo_front_porch");
    expect(caps.snapshotUrl).toBe("/demo/camera-porch.svg");
    expect(caps.streamTypes).toEqual(["webrtc", "snapshot"]);
    expect(caps.snapshotRefreshMs).toBe(2500);
    expect(await caps.getStreamUrl?.("webrtc")).toBe("/demo/stream/webrtc");
    expect(await caps.negotiateWebRtc?.("v=0")).toEqual({ answerSdp: "v=0" });
    expect(negotiateWebRtc).toHaveBeenCalledWith("v=0");
  });

  it("defers offline state mutations until simulateReconnect and supports full resynced state snapshots", () => {
    const client = new FakeHaClient(
      {
        "light.demo_living_ceiling": makeLight("light.demo_living_ceiling", "off"),
        "light.demo_studio_desk": makeLight("light.demo_studio_desk", "on"),
      },
      { initialStatus: "connected" },
    );

    const entitySnapshots: Array<Record<string, HaEntityState>> = [];
    const statuses: string[] = [];
    client.subscribeEntities((states) => entitySnapshots.push(states));
    client.subscribeConnection((status) => statuses.push(status));

    client.simulateDisconnect();
    client.setOfflineEntityState(
      "light.demo_living_ceiling",
      makeLight("light.demo_living_ceiling", "on"),
    );

    // Offline mutation must not emit before reconnect
    expect(entitySnapshots).toHaveLength(1);
    expect(entitySnapshots[0]?.["light.demo_living_ceiling"]?.state).toBe("off");

    // Reconnect reconciles the offline mutation
    client.simulateReconnect();
    expect(statuses.at(-1)).toBe("connected");
    expect(entitySnapshots).toHaveLength(2);
    expect(entitySnapshots[1]?.["light.demo_living_ceiling"]?.state).toBe("on");

    // Reconnect with an explicit resynced snapshot replaces full state dictionary
    client.simulateDisconnect();
    client.simulateReconnect({
      "light.demo_living_ceiling": makeLight("light.demo_living_ceiling", "off"),
      "light.demo_hallway": makeLight("light.demo_hallway", "on"),
    });

    expect(entitySnapshots).toHaveLength(3);
    expect(Object.keys(entitySnapshots[2] ?? {}).sort()).toEqual([
      "light.demo_hallway",
      "light.demo_living_ceiling",
    ]);
    expect(entitySnapshots[2]?.["light.demo_living_ceiling"]?.state).toBe("off");
    expect(entitySnapshots[2]?.["light.demo_studio_desk"]).toBeUndefined();
  });
});
