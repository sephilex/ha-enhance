import { describe, expect, it } from "vitest";
import { DashboardConfigSchema } from "../schema/dashboardConfig";
import { DemoConfigLoader, createDemoInitialStates, createDemoHaClient } from "./demoConfigLoader";

describe("DemoConfigLoader & sanitized demo config", () => {
  it("loads a valid Schema v1 two-floor demo config with strictly *.demo_* entity IDs", async () => {
    const loader = new DemoConfigLoader();
    const config = await loader.loadConfig();

    expect(() => DashboardConfigSchema.parse(config)).not.toThrow();
    expect(config.floors.map((floor) => floor.name)).toEqual([
      "Ground Floor",
      "Upper Floor",
    ]);

    const demoEntityPattern = /^[a-z_]+\.demo_[a-z0-9_]+$/;
    expect(config.entities.length).toBeGreaterThanOrEqual(6);
    for (const entity of config.entities) {
      expect(entity.entityId).toMatch(demoEntityPattern);
    }
    for (const floor of config.floors) {
      for (const overlay of floor.v2d.overlays ?? []) {
        expect(overlay.entityId).toMatch(demoEntityPattern);
      }
    }
    for (const widget of config.summaryWidgets ?? []) {
      expect(widget.entityId).toMatch(demoEntityPattern);
    }
  });

  it("resolves asset URLs respecting Vite BASE_URL without double slashes", () => {
    const rootLoader = new DemoConfigLoader("/");
    expect(rootLoader.resolveAssetUrl("demo/ground-floor.svg")).toBe("/demo/ground-floor.svg");
    expect(rootLoader.resolveAssetUrl("/demo/ground-floor.svg")).toBe("/demo/ground-floor.svg");

    const subpathLoader = new DemoConfigLoader("/local/ha-enhance/");
    expect(subpathLoader.resolveAssetUrl("demo/ground-floor.svg")).toBe(
      "/local/ha-enhance/demo/ground-floor.svg",
    );
    expect(subpathLoader.resolveAssetUrl("/demo/upper-floor.svg")).toBe(
      "/local/ha-enhance/demo/upper-floor.svg",
    );
    expect(subpathLoader.resolveAssetUrl("https://example.invalid/asset.svg")).toBe(
      "https://example.invalid/asset.svg",
    );
  });

  it("creates initial demo entity states and camera capabilities matching demo entities", async () => {
    const loader = new DemoConfigLoader("/");
    const config = await loader.loadConfig();
    const initialStates = createDemoInitialStates();

    for (const entity of config.entities) {
      expect(initialStates[entity.entityId]).toBeDefined();
    }

    const fakeHa = createDemoHaClient(loader);
    const camCaps = await fakeHa.getCameraCapabilities("camera.demo_front_porch");
    expect(camCaps.snapshotUrl).toBe("/demo/camera-porch.svg");
    expect(camCaps.streamTypes).toContain("snapshot");
  });
});
