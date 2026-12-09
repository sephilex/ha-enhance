import type { HaEntityState } from "../contracts";
import type { DashboardConfig } from "../schema/dashboardConfig";

export const DEMO_DASHBOARD_CONFIG: DashboardConfig = {
  schemaVersion: 1,
  dashboard: {
    title: "HA Enhance Demo",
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
            id: "overlay-living-ceiling",
            entityId: "light.demo_living_ceiling",
            image: "demo/overlay-living-ceiling.svg",
            cropX: 196,
            cropY: 180,
            width: 600,
            height: 480,
            sourceWidth: 1600,
            sourceHeight: 1000,
            blendMode: "screen",
          },
          {
            id: "overlay-kitchen-island",
            entityId: "light.demo_kitchen_island",
            image: "demo/overlay-kitchen-island.svg",
            cropX: 850,
            cropY: 170,
            width: 540,
            height: 420,
            sourceWidth: 1600,
            sourceHeight: 1000,
            blendMode: "screen",
          },
        ],
      },
    },
    {
      id: "upper",
      name: "Upper Floor",
      order: 1,
      v2d: {
        baseImage: "demo/upper-floor.svg",
        floorPlanImage: "demo/upper-floor.svg",
        sourceWidth: 1600,
        sourceHeight: 1000,
        overlays: [
          {
            id: "overlay-studio-desk",
            entityId: "light.demo_studio_desk",
            image: "demo/overlay-studio-desk.svg",
            cropX: 220,
            cropY: 200,
            width: 520,
            height: 420,
            sourceWidth: 1600,
            sourceHeight: 1000,
            blendMode: "screen",
          },
          {
            id: "overlay-bedroom-lamp",
            entityId: "light.demo_bedroom_lamp",
            image: "demo/overlay-bedroom-lamp.svg",
            cropX: 976,
            cropY: 330,
            width: 480,
            height: 420,
            sourceWidth: 1600,
            sourceHeight: 1000,
            blendMode: "screen",
          },
        ],
      },
    },
  ],
  entities: [
    {
      id: "demo-living-ceiling",
      entityId: "light.demo_living_ceiling",
      floorId: "ground",
      kind: "light",
      label: "Living Ceiling",
      icon: "bulb",
      quickControl: true,
      views: {
        v2d: { x: 0.31, y: 0.42 },
      },
    },
    {
      id: "demo-kitchen-island",
      entityId: "light.demo_kitchen_island",
      floorId: "ground",
      kind: "light",
      label: "Kitchen Island",
      icon: "bulb",
      quickControl: true,
      views: {
        v2d: { x: 0.7, y: 0.38 },
      },
    },
    {
      id: "demo-living-ac",
      entityId: "climate.demo_living_ac",
      floorId: "ground",
      kind: "climate",
      label: "Living AC",
      icon: "thermometer",
      quickControl: false,
      views: {
        v2d: { x: 0.46, y: 0.69 },
      },
    },
    {
      id: "demo-living-blinds",
      entityId: "cover.demo_living_blinds",
      floorId: "ground",
      kind: "cover",
      label: "Living Blinds",
      icon: "blinds",
      quickControl: false,
      views: {
        v2d: { x: 0.21, y: 0.87 },
      },
    },
    {
      id: "demo-front-porch",
      entityId: "camera.demo_front_porch",
      floorId: "ground",
      kind: "camera",
      label: "Front Porch",
      icon: "camera",
      quickControl: false,
      views: {
        v2d: { x: 0.16, y: 0.21 },
      },
    },
    {
      id: "demo-studio-desk",
      entityId: "light.demo_studio_desk",
      floorId: "upper",
      kind: "light",
      label: "Studio Desk",
      icon: "bulb",
      quickControl: true,
      views: {
        v2d: { x: 0.3, y: 0.41 },
      },
    },
    {
      id: "demo-bedroom-lamp",
      entityId: "light.demo_bedroom_lamp",
      floorId: "upper",
      kind: "light",
      label: "Bedroom Lamp",
      icon: "bulb",
      quickControl: true,
      views: {
        v2d: { x: 0.76, y: 0.54 },
      },
    },
  ],
  summaryWidgets: [
    {
      id: "summary-living-climate",
      entityId: "climate.demo_living_ac",
      label: "Living Climate",
      kind: "climate",
      floorId: "ground",
      unit: "°C",
    },
    {
      id: "summary-porch-camera",
      entityId: "camera.demo_front_porch",
      label: "Front Porch",
      kind: "camera",
      floorId: "ground",
    },
  ],
};

export function createDemoInitialStates(): Record<string, HaEntityState> {
  return {
    "light.demo_living_ceiling": {
      entity_id: "light.demo_living_ceiling",
      state: "on",
      attributes: {
        friendly_name: "Living Ceiling",
        brightness: 215,
        color_temp_kelvin: 3000,
      },
    },
    "light.demo_kitchen_island": {
      entity_id: "light.demo_kitchen_island",
      state: "off",
      attributes: {
        friendly_name: "Kitchen Island",
        brightness: 0,
      },
    },
    "climate.demo_living_ac": {
      entity_id: "climate.demo_living_ac",
      state: "cool",
      attributes: {
        friendly_name: "Living AC",
        current_temperature: 23.5,
        temperature: 22,
        hvac_modes: ["off", "cool", "heat", "auto"],
      },
    },
    "cover.demo_living_blinds": {
      entity_id: "cover.demo_living_blinds",
      state: "open",
      attributes: {
        friendly_name: "Living Blinds",
        current_position: 85,
      },
    },
    "camera.demo_front_porch": {
      entity_id: "camera.demo_front_porch",
      state: "idle",
      attributes: {
        friendly_name: "Front Porch",
      },
    },
    "light.demo_studio_desk": {
      entity_id: "light.demo_studio_desk",
      state: "off",
      attributes: {
        friendly_name: "Studio Desk",
        brightness: 0,
      },
    },
    "light.demo_bedroom_lamp": {
      entity_id: "light.demo_bedroom_lamp",
      state: "on",
      attributes: {
        friendly_name: "Bedroom Lamp",
        brightness: 160,
        color_temp_kelvin: 2700,
      },
    },
  };
}
