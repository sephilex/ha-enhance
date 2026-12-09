import { describe, expect, it } from "vitest";
import { z } from "zod";
import committedDashboardSchema from "../../schemas/dashboard-config.v1.schema.json";
import committedFloorManifestSchema from "../../schemas/floor-manifest.v1.schema.json";
import {
  type DashboardConfig,
  DashboardConfigSchema,
  FloorManifestV1Schema,
} from "./dashboardConfig";

function makeValidConfig(): DashboardConfig {
  return {
    schemaVersion: 1,
    dashboard: {
      title: "Smart Home",
      defaultFloorId: "ground",
    },
    floors: [
      {
        id: "ground",
        name: "Ground Floor",
        order: 0,
        v2d: {
          baseImage: "demo/ground-floor.svg",
          floorPlanImage: "demo/ground-floor.svg",
          sourceWidth: 1600,
          sourceHeight: 1000,
          overlays: [
            {
              id: "ov-living-ceiling",
              entityId: "light.demo_living_ceiling",
              image: "demo/overlay-living-ceiling.svg",
              cropX: 120,
              cropY: 90,
              width: 520,
              height: 410,
              sourceWidth: 1600,
              sourceHeight: 1000,
              blendMode: "screen",
            },
          ],
        },
        v3d: {
          modelUrl: "demo/ground.glb",
          cameraPosition: [0, 8, 12],
        },
      },
    ],
    entities: [
      {
        id: "ent-living-ceiling",
        entityId: "light.demo_living_ceiling",
        floorId: "ground",
        kind: "light",
        label: "Living Ceiling",
        icon: "bulb",
        quickControl: true,
        views: {
          v2d: { x: 0.32, y: 0.41 },
          v3d: { position: [1.5, 2.4, -0.8] },
        },
      },
      {
        id: "ent-living-ac",
        entityId: "climate.demo_living_ac",
        floorId: "ground",
        kind: "climate",
        label: "Living AC",
        views: {
          v2d: { x: 0.5, y: 0.25 },
        },
      },
    ],
    summaryWidgets: [
      {
        id: "sum-living-temp",
        entityId: "climate.demo_living_ac",
        label: "Living Temp",
        kind: "climate",
        floorId: "ground",
        unit: "°C",
      },
    ],
  };
}

describe("DashboardConfigSchema v1", () => {
  it("parses a valid v1 dashboard config with decoupled v2d and forward-compatible v3d metadata", () => {
    const parsed = DashboardConfigSchema.parse(makeValidConfig());

    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.floors[0]?.v2d.overlays).toHaveLength(1);
    expect(parsed.floors[0]?.v3d).toEqual({
      modelUrl: "demo/ground.glb",
      cameraPosition: [0, 8, 12],
    });
    expect(parsed.entities[0]?.views?.v2d).toEqual({ x: 0.32, y: 0.41 });
    expect(parsed.entities[0]?.views?.v3d).toEqual({ position: [1.5, 2.4, -0.8] });
    expect(parsed.summaryWidgets?.[0]?.unit).toBe("°C");
  });

  it("rejects unsupported schemaVersion values", () => {
    const bad = { ...makeValidConfig(), schemaVersion: 2 };
    const result = DashboardConfigSchema.safeParse(bad);
    expect(result.success).toBe(false);
  });

  it("rejects normalized v2d entity coordinates outside [0, 1]", () => {
    const bad = makeValidConfig();
    bad.entities[0] = {
      ...bad.entities[0],
      views: { v2d: { x: 1.25, y: 0.5 } },
    };
    expect(DashboardConfigSchema.safeParse(bad).success).toBe(false);

    bad.entities[0] = {
      ...bad.entities[0],
      views: { v2d: { x: 0.5, y: -0.05 } },
    };
    expect(DashboardConfigSchema.safeParse(bad).success).toBe(false);
  });

  it("rejects unknown entity kinds", () => {
    const bad = makeValidConfig();
    bad.entities[0] = {
      ...bad.entities[0],
      kind: "vacuum" as never,
    };
    expect(DashboardConfigSchema.safeParse(bad).success).toBe(false);
  });
});

describe("FloorManifestV1Schema", () => {
  it("parses a valid v1 floor manifest with overlays and optional anchors", () => {
    const parsed = FloorManifestV1Schema.parse({
      schemaVersion: 1,
      floorId: "ground",
      baseImage: "ground-base.png",
      sourceWidth: 1920,
      sourceHeight: 1080,
      overlays: [
        {
          id: "ov-1",
          entityId: "light.demo_living_ceiling",
          image: "ov-1.png",
          cropX: 100,
          cropY: 200,
          width: 300,
          height: 250,
          sourceWidth: 1920,
          sourceHeight: 1080,
          blendMode: "screen",
        },
      ],
      anchors: [
        {
          id: "anchor-1",
          entityId: "light.demo_living_ceiling",
          label: "Living Ceiling",
          x: 0.25,
          y: 0.35,
        },
      ],
    });

    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.overlays).toHaveLength(1);
    expect(parsed.anchors).toHaveLength(1);
  });
});

describe("committed JSON Schema artifacts", () => {
  it("matches freshly exported dashboard-config.v1 and floor-manifest.v1 JSON Schemas", () => {
    expect(committedDashboardSchema).toEqual(z.toJSONSchema(DashboardConfigSchema));
    expect(committedFloorManifestSchema).toEqual(z.toJSONSchema(FloorManifestV1Schema));
  });
});
