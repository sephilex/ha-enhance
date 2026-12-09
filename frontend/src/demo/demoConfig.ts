import type { HaEntityState } from "../contracts";
import { FloorManifestV1Schema, type DashboardConfig } from "../schema/dashboardConfig";
import groundManifestRaw from "./manifests/ground.manifest.json";
import upperManifestRaw from "./manifests/upper.manifest.json";

const groundManifest = FloorManifestV1Schema.parse(groundManifestRaw);
const upperManifest = FloorManifestV1Schema.parse(upperManifestRaw);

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
        baseImage: groundManifest.baseImage,
        floorPlanImage: groundManifest.baseImage,
        sourceWidth: groundManifest.sourceWidth,
        sourceHeight: groundManifest.sourceHeight,
        overlays: groundManifest.overlays,
      },
      environment: {
        temperatureEntityId: "sensor.demo_ground_temperature",
        humidityEntityId: "sensor.demo_ground_humidity",
        weatherEntityId: "weather.demo_home",
        powerEntityId: "sensor.demo_ground_power",
        energyEntityId: "sensor.demo_ground_energy",
        occupancyEntityIds: [
          "binary_sensor.demo_living_occupancy",
          "binary_sensor.demo_hallway_motion",
        ],
      },
      quickTiles: [
        {
          id: "tile-ground-coffee",
          entityId: "switch.demo_coffee_maker",
          label: "Coffee Maker",
          kind: "switch",
        },
        {
          id: "tile-ground-guest",
          entityId: "input_boolean.demo_guest_mode",
          label: "Guest Mode",
          kind: "input_boolean",
        },
        {
          id: "tile-ground-movie",
          entityId: "scene.demo_movie_night",
          label: "Movie Night",
          kind: "scene",
        },
        {
          id: "tile-ground-goodnight",
          entityId: "script.demo_goodnight",
          label: "Goodnight Routine",
          kind: "script",
        },
        {
          id: "tile-ground-ac",
          entityId: "climate.demo_living_ac",
          label: "Living AC",
          kind: "climate",
        },
        {
          id: "tile-ground-blinds",
          entityId: "cover.demo_living_blinds",
          label: "Living Blinds",
          kind: "cover",
        },
      ],
    },
    {
      id: "upper",
      name: "Upper Floor",
      order: 1,
      v2d: {
        baseImage: upperManifest.baseImage,
        floorPlanImage: upperManifest.baseImage,
        sourceWidth: upperManifest.sourceWidth,
        sourceHeight: upperManifest.sourceHeight,
        overlays: upperManifest.overlays,
      },
      environment: {
        temperatureEntityId: "sensor.demo_upper_temperature",
        humidityEntityId: "sensor.demo_upper_humidity",
        weatherEntityId: "weather.demo_home",
        powerEntityId: "sensor.demo_upper_power",
        energyEntityId: "sensor.demo_upper_energy",
        occupancyEntityIds: ["binary_sensor.demo_bedroom_presence"],
      },
      quickTiles: [
        {
          id: "tile-upper-fan",
          entityId: "switch.demo_studio_fan",
          label: "Studio Fan",
          kind: "switch",
        },
        {
          id: "tile-upper-sleep",
          entityId: "input_boolean.demo_sleep_mode",
          label: "Sleep Mode",
          kind: "input_boolean",
        },
        {
          id: "tile-upper-focus",
          entityId: "scene.demo_studio_focus",
          label: "Studio Focus",
          kind: "scene",
        },
      ],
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
    "sensor.demo_ground_temperature": {
      entity_id: "sensor.demo_ground_temperature",
      state: "23.2",
      attributes: {
        friendly_name: "Ground Temperature",
        unit_of_measurement: "°C",
        device_class: "temperature",
      },
    },
    "sensor.demo_ground_humidity": {
      entity_id: "sensor.demo_ground_humidity",
      state: "48",
      attributes: {
        friendly_name: "Ground Humidity",
        unit_of_measurement: "%",
        device_class: "humidity",
      },
    },
    "weather.demo_home": {
      entity_id: "weather.demo_home",
      state: "partlycloudy",
      attributes: {
        friendly_name: "Home Weather",
        temperature: 21,
        temperature_unit: "°C",
      },
    },
    "sensor.demo_ground_power": {
      entity_id: "sensor.demo_ground_power",
      state: "420",
      attributes: {
        friendly_name: "Ground Power",
        unit_of_measurement: "W",
        device_class: "power",
      },
    },
    "sensor.demo_ground_energy": {
      entity_id: "sensor.demo_ground_energy",
      state: "6.4",
      attributes: {
        friendly_name: "Ground Energy",
        unit_of_measurement: "kWh",
        device_class: "energy",
      },
    },
    "binary_sensor.demo_living_occupancy": {
      entity_id: "binary_sensor.demo_living_occupancy",
      state: "on",
      attributes: {
        friendly_name: "Living Occupancy",
        device_class: "occupancy",
      },
    },
    "binary_sensor.demo_hallway_motion": {
      entity_id: "binary_sensor.demo_hallway_motion",
      state: "off",
      attributes: {
        friendly_name: "Hallway Motion",
        device_class: "motion",
      },
    },
    "sensor.demo_upper_temperature": {
      entity_id: "sensor.demo_upper_temperature",
      state: "21.8",
      attributes: {
        friendly_name: "Upper Temperature",
        unit_of_measurement: "°C",
        device_class: "temperature",
      },
    },
    "sensor.demo_upper_humidity": {
      entity_id: "sensor.demo_upper_humidity",
      state: "52",
      attributes: {
        friendly_name: "Upper Humidity",
        unit_of_measurement: "%",
        device_class: "humidity",
      },
    },
    "sensor.demo_upper_power": {
      entity_id: "sensor.demo_upper_power",
      state: "145",
      attributes: {
        friendly_name: "Upper Power",
        unit_of_measurement: "W",
        device_class: "power",
      },
    },
    "sensor.demo_upper_energy": {
      entity_id: "sensor.demo_upper_energy",
      state: "2.1",
      attributes: {
        friendly_name: "Upper Energy",
        unit_of_measurement: "kWh",
        device_class: "energy",
      },
    },
    "binary_sensor.demo_bedroom_presence": {
      entity_id: "binary_sensor.demo_bedroom_presence",
      state: "off",
      attributes: {
        friendly_name: "Bedroom Presence",
        device_class: "presence",
      },
    },
    "switch.demo_coffee_maker": {
      entity_id: "switch.demo_coffee_maker",
      state: "off",
      attributes: {
        friendly_name: "Coffee Maker",
      },
    },
    "input_boolean.demo_guest_mode": {
      entity_id: "input_boolean.demo_guest_mode",
      state: "off",
      attributes: {
        friendly_name: "Guest Mode",
      },
    },
    "scene.demo_movie_night": {
      entity_id: "scene.demo_movie_night",
      state: "scening",
      attributes: {
        friendly_name: "Movie Night",
      },
    },
    "script.demo_goodnight": {
      entity_id: "script.demo_goodnight",
      state: "off",
      attributes: {
        friendly_name: "Goodnight Routine",
      },
    },
    "switch.demo_studio_fan": {
      entity_id: "switch.demo_studio_fan",
      state: "on",
      attributes: {
        friendly_name: "Studio Fan",
      },
    },
    "input_boolean.demo_sleep_mode": {
      entity_id: "input_boolean.demo_sleep_mode",
      state: "off",
      attributes: {
        friendly_name: "Sleep Mode",
      },
    },
    "scene.demo_studio_focus": {
      entity_id: "scene.demo_studio_focus",
      state: "scening",
      attributes: {
        friendly_name: "Studio Focus",
      },
    },
  };
}
