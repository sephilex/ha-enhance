import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkCssText } from "../../scripts/check-css-compat.mjs";
import { FakeHaClient } from "../adapters/fakeHaClient";
import type { ConfigLoader, HaEntityState } from "../contracts";
import { DEMO_DASHBOARD_CONFIG, createDemoInitialStates } from "../demo/demoConfig";
import { DemoConfigLoader, createDemoHaClient } from "../demo/demoConfigLoader";
import { DashboardConfigSchema, type DashboardConfig } from "../schema/dashboardConfig";
import { parseDashboardConfigTolerant } from "../schema/tolerantConfig";
import { DashboardProvider } from "../state/DashboardContext";
import { createDashboardStore } from "../state/createDashboardStore";
import { ToastHost } from "./ToastHost";
import { FloorEnvironmentSummary } from "./FloorEnvironmentSummary";
import { QuickControlTiles } from "./QuickControlTiles";
import { SummarySlot } from "./ShellSections";

async function readFrontendText(relativeFromThisTest: string): Promise<string> {
  const fs = (await import(/* @vite-ignore */ ["node", "fs"].join(":"))) as {
    readFileSync(path: URL, encoding: "utf8"): string;
  };
  return fs.readFileSync(new URL(relativeFromThisTest, import.meta.url), "utf8");
}

function makeBaseV1Config(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    dashboard: {
      title: "Test Smart Home",
      defaultFloorId: "ground",
    },
    floors: [
      {
        id: "ground",
        name: "Ground Floor",
        order: 0,
        v2d: {
          baseImage: "demo/ground-floor.svg",
          sourceWidth: 1600,
          sourceHeight: 1000,
        },
        environment: {
          temperatureEntityId: "sensor.test_ground_temp",
          humidityEntityId: "sensor.test_ground_humidity",
          weatherEntityId: "weather.test_home",
          powerEntityId: "sensor.test_ground_power",
          energyEntityId: "sensor.test_ground_energy",
          occupancyEntityIds: [
            "binary_sensor.test_living_occupancy",
            "binary_sensor.test_hallway_motion",
          ],
        },
        quickTiles: [
          {
            id: "tile-switch",
            entityId: "switch.test_coffee_maker",
            label: "Coffee Maker",
            kind: "switch",
          },
          {
            id: "tile-input-boolean",
            entityId: "input_boolean.test_guest_mode",
            label: "Guest Mode",
            kind: "input_boolean",
          },
          {
            id: "tile-script",
            entityId: "script.test_goodnight",
            label: "Goodnight Routine",
            kind: "script",
          },
          {
            id: "tile-scene",
            entityId: "scene.test_movie_night",
            label: "Movie Night",
            kind: "scene",
          },
          {
            id: "tile-climate",
            entityId: "climate.test_living_ac",
            label: "Living AC",
            kind: "climate",
          },
          {
            id: "tile-cover",
            entityId: "cover.test_living_blinds",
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
          baseImage: "demo/upper-floor.svg",
          sourceWidth: 1600,
          sourceHeight: 1000,
        },
        environment: {
          temperatureEntityId: "sensor.test_upper_temp",
          humidityEntityId: "sensor.test_upper_humidity",
          weatherEntityId: "weather.test_home",
          powerEntityId: "sensor.test_upper_power",
          energyEntityId: "sensor.test_upper_energy",
          occupancyEntityIds: ["binary_sensor.test_bedroom_presence"],
        },
        quickTiles: [
          {
            id: "tile-upper-switch",
            entityId: "switch.test_studio_fan",
            label: "Studio Fan",
            kind: "switch",
          },
        ],
      },
    ],
    entities: [
      {
        id: "ent-living-ac",
        entityId: "climate.test_living_ac",
        floorId: "ground",
        kind: "climate",
        label: "Living AC",
      },
      {
        id: "ent-living-blinds",
        entityId: "cover.test_living_blinds",
        floorId: "ground",
        kind: "cover",
        label: "Living Blinds",
      },
    ],
  };
}

function makeTestStates(): Record<string, HaEntityState> {
  return {
    "sensor.test_ground_temp": {
      entity_id: "sensor.test_ground_temp",
      state: "23.4",
      attributes: {
        friendly_name: "Ground Temperature",
        unit_of_measurement: "°C",
        device_class: "temperature",
      },
    },
    "sensor.test_ground_humidity": {
      entity_id: "sensor.test_ground_humidity",
      state: "47",
      attributes: {
        friendly_name: "Ground Humidity",
        unit_of_measurement: "%",
        device_class: "humidity",
      },
    },
    "weather.test_home": {
      entity_id: "weather.test_home",
      state: "partlycloudy",
      attributes: {
        friendly_name: "Home Weather",
        temperature: 19,
        temperature_unit: "°C",
      },
    },
    "sensor.test_ground_power": {
      entity_id: "sensor.test_ground_power",
      state: "510",
      attributes: {
        friendly_name: "Ground Power",
        unit_of_measurement: "W",
        device_class: "power",
      },
    },
    "sensor.test_ground_energy": {
      entity_id: "sensor.test_ground_energy",
      state: "8.2",
      attributes: {
        friendly_name: "Ground Energy",
        unit_of_measurement: "kWh",
        device_class: "energy",
      },
    },
    "binary_sensor.test_living_occupancy": {
      entity_id: "binary_sensor.test_living_occupancy",
      state: "on",
      attributes: {
        friendly_name: "Living Occupancy",
        device_class: "occupancy",
      },
    },
    "binary_sensor.test_hallway_motion": {
      entity_id: "binary_sensor.test_hallway_motion",
      state: "off",
      attributes: {
        friendly_name: "Hallway Motion",
        device_class: "motion",
      },
    },
    "sensor.test_upper_temp": {
      entity_id: "sensor.test_upper_temp",
      state: "21.1",
      attributes: {
        friendly_name: "Upper Temperature",
        unit_of_measurement: "°C",
        device_class: "temperature",
      },
    },
    "sensor.test_upper_humidity": {
      entity_id: "sensor.test_upper_humidity",
      state: "54",
      attributes: {
        friendly_name: "Upper Humidity",
        unit_of_measurement: "%",
        device_class: "humidity",
      },
    },
    "sensor.test_upper_power": {
      entity_id: "sensor.test_upper_power",
      state: "130",
      attributes: {
        friendly_name: "Upper Power",
        unit_of_measurement: "W",
        device_class: "power",
      },
    },
    "sensor.test_upper_energy": {
      entity_id: "sensor.test_upper_energy",
      state: "2.5",
      attributes: {
        friendly_name: "Upper Energy",
        unit_of_measurement: "kWh",
        device_class: "energy",
      },
    },
    "binary_sensor.test_bedroom_presence": {
      entity_id: "binary_sensor.test_bedroom_presence",
      state: "off",
      attributes: {
        friendly_name: "Bedroom Presence",
        device_class: "presence",
      },
    },
    "switch.test_coffee_maker": {
      entity_id: "switch.test_coffee_maker",
      state: "off",
      attributes: { friendly_name: "Coffee Maker" },
    },
    "input_boolean.test_guest_mode": {
      entity_id: "input_boolean.test_guest_mode",
      state: "off",
      attributes: { friendly_name: "Guest Mode" },
    },
    "script.test_goodnight": {
      entity_id: "script.test_goodnight",
      state: "off",
      attributes: { friendly_name: "Goodnight Routine" },
    },
    "scene.test_movie_night": {
      entity_id: "scene.test_movie_night",
      state: "scening",
      attributes: { friendly_name: "Movie Night" },
    },
    "climate.test_living_ac": {
      entity_id: "climate.test_living_ac",
      state: "cool",
      attributes: { friendly_name: "Living AC", temperature: 22, current_temperature: 23.5 },
    },
    "cover.test_living_blinds": {
      entity_id: "cover.test_living_blinds",
      state: "open",
      attributes: { friendly_name: "Living Blinds", current_position: 85 },
    },
    "switch.test_studio_fan": {
      entity_id: "switch.test_studio_fan",
      state: "on",
      attributes: { friendly_name: "Studio Fan" },
    },
  };
}

function makeConfigLoader(rawPayload: unknown): ConfigLoader {
  return {
    async loadConfig() {
      return rawPayload as DashboardConfig;
    },
    async loadRawConfig() {
      return rawPayload;
    },
    resolveAssetUrl(rel) {
      return `/${rel}`;
    },
  };
}

describe("Schema v1 & Tolerant Config for Floor Environment and Quick Tiles (#13)", () => {
  it("preserves Schema v1 backward compatibility when environment and quickTiles are omitted", () => {
    const legacyRaw = makeBaseV1Config();
    const floors = legacyRaw.floors as Array<Record<string, unknown>>;
    delete floors[0].environment;
    delete floors[0].quickTiles;
    delete floors[1].environment;
    delete floors[1].quickTiles;

    const strictParsed = DashboardConfigSchema.parse(legacyRaw);
    expect(strictParsed.schemaVersion).toBe(1);
    expect(strictParsed.floors[0]?.environment).toBeUndefined();
    expect(strictParsed.floors[0]?.quickTiles).toBeUndefined();

    const tolerant = parseDashboardConfigTolerant(legacyRaw);
    expect(tolerant.issues).toEqual([]);
    expect(tolerant.config).not.toBeNull();
  });

  it("enforces unique quickTile ids per floor in strict DashboardConfigSchema", () => {
    const raw = makeBaseV1Config();
    const floors = raw.floors as Array<Record<string, unknown>>;
    const tiles = floors[0].quickTiles as Array<Record<string, unknown>>;
    tiles.push({
      id: "tile-switch",
      entityId: "switch.test_duplicate",
      label: "Duplicate Tile",
      kind: "switch",
    });

    const result = DashboardConfigSchema.safeParse(raw);
    expect(result.success).toBe(false);
  });

  it("tolerantly drops invalid environment and malformed/duplicate quickTiles without dropping valid floors", () => {
    const raw = makeBaseV1Config();
    const floors = raw.floors as Array<Record<string, unknown>>;
    floors[0].environment = {
      temperatureEntityId: "",
      unexpectedVendorKey: "vendor_private",
    };
    floors[0].quickTiles = [
      ...(floors[0].quickTiles as Array<Record<string, unknown>>),
      {
        id: "tile-bad-kind",
        entityId: "vacuum.test_bot",
        label: "Bad Kind",
        kind: "vacuum",
      },
      {
        id: "tile-switch",
        entityId: "switch.test_dup",
        label: "Duplicate Switch",
        kind: "switch",
      },
    ];
    floors[1].quickTiles = "not-an-array";

    const tolerant = parseDashboardConfigTolerant(raw, "en");
    expect(tolerant.config).not.toBeNull();
    expect(DashboardConfigSchema.safeParse(tolerant.config).success).toBe(true);
    expect(tolerant.config?.floors).toHaveLength(2);
    expect(tolerant.config?.floors[0]?.environment).toBeUndefined();
    expect(tolerant.config?.floors[0]?.quickTiles).toHaveLength(6);
    expect(tolerant.config?.floors[1]?.quickTiles).toBeUndefined();

    const issueCodes = tolerant.issues.map((issue) => issue.code);
    expect(issueCodes).toContain("invalid_floor_environment");
    expect(issueCodes).toContain("invalid_quick_tile");
    expect(issueCodes).toContain("duplicate_quick_tile_id");
    expect(issueCodes).toContain("invalid_quick_tiles_section");
  });
});

describe("FloorEnvironmentSummary (#13)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("displays per-floor temperature, humidity, current weather, power/energy sensors, and generic occupancy badges, updating on floor switch", async () => {
    const raw = makeBaseV1Config();
    const haClient = new FakeHaClient(makeTestStates());
    const store = createDashboardStore(haClient, makeConfigLoader(raw));
    const dispose = await store.getState().initialize();

    try {
      render(
        <DashboardProvider store={store} haClient={haClient}>
          <FloorEnvironmentSummary />
        </DashboardProvider>,
      );

      // Ground floor initial metrics
      expect(screen.getByText(/23\.4\s*°C/)).toBeInTheDocument();
      expect(screen.getByText(/47\s*%/)).toBeInTheDocument();
      expect(screen.getByText(/Partly Cloudy/i)).toBeInTheDocument();
      expect(screen.getByText(/19\s*°C/)).toBeInTheDocument();
      expect(screen.getByText(/510\s*W/)).toBeInTheDocument();
      expect(screen.getByText(/8\.2\s*kWh/)).toBeInTheDocument();

      // Generic occupancy/motion badges
      const livingBadge = screen.getByText("Living Occupancy").closest("[data-occupied]");
      expect(livingBadge).toHaveAttribute("data-occupied", "true");
      expect(within(livingBadge as HTMLElement).getByText("Occupied")).toBeInTheDocument();

      const hallwayBadge = screen.getByText("Hallway Motion").closest("[data-occupied]");
      expect(hallwayBadge).toHaveAttribute("data-occupied", "false");
      expect(within(hallwayBadge as HTMLElement).getByText("Clear")).toBeInTheDocument();

      // Switch to Upper Floor -> updates temperature, humidity, power, energy, and presence badge
      act(() => {
        store.getState().setActiveFloor("upper");
      });

      expect(screen.getByText(/21\.1\s*°C/)).toBeInTheDocument();
      expect(screen.getByText(/54\s*%/)).toBeInTheDocument();
      expect(screen.getByText(/130\s*W/)).toBeInTheDocument();
      expect(screen.getByText(/2\.5\s*kWh/)).toBeInTheDocument();
      expect(screen.queryByText("Living Occupancy")).not.toBeInTheDocument();

      const bedroomBadge = screen.getByText("Bedroom Presence").closest("[data-occupied]");
      expect(bedroomBadge).toHaveAttribute("data-occupied", "false");
      expect(within(bedroomBadge as HTMLElement).getByText("Clear")).toBeInTheDocument();

      // Live HA state update flips Bedroom Presence to Occupied
      act(() => {
        haClient.setEntityState("binary_sensor.test_bedroom_presence", {
          entity_id: "binary_sensor.test_bedroom_presence",
          state: "on",
          attributes: {
            friendly_name: "Bedroom Presence",
            device_class: "presence",
          },
        });
      });

      expect(screen.getByText("Bedroom Presence").closest("[data-occupied]")).toHaveAttribute(
        "data-occupied",
        "true",
      );
      expect(screen.getByText("Occupied")).toBeInTheDocument();
    } finally {
      dispose();
    }
  });

  it("ignores non-binary_sensor or non-occupancy device_class sensors and degrades unavailable sensors to '—'", async () => {
    const raw = makeBaseV1Config();
    const floors = raw.floors as Array<Record<string, unknown>>;
    (floors[0].environment as Record<string, unknown>).occupancyEntityIds = [
      "binary_sensor.test_living_occupancy",
      "binary_sensor.test_front_door",
      "sensor.vendor_mmwave_private",
    ];

    const states = makeTestStates();
    states["sensor.test_ground_power"] = {
      entity_id: "sensor.test_ground_power",
      state: "unavailable",
      attributes: { friendly_name: "Ground Power", unit_of_measurement: "W" },
    };
    states["binary_sensor.test_front_door"] = {
      entity_id: "binary_sensor.test_front_door",
      state: "on",
      attributes: { friendly_name: "Front Door", device_class: "door" },
    };
    states["sensor.vendor_mmwave_private"] = {
      entity_id: "sensor.vendor_mmwave_private",
      state: "occupied",
      attributes: { friendly_name: "Vendor Radar" },
    };

    const haClient = new FakeHaClient(states);
    const store = createDashboardStore(haClient, makeConfigLoader(raw));
    const dispose = await store.getState().initialize();

    try {
      render(
        <DashboardProvider store={store} haClient={haClient}>
          <FloorEnvironmentSummary />
        </DashboardProvider>,
      );

      expect(screen.getByText("Living Occupancy")).toBeInTheDocument();
      expect(screen.queryByText("Front Door")).not.toBeInTheDocument();
      expect(screen.queryByText("Vendor Radar")).not.toBeInTheDocument();
      expect(screen.getByText("—")).toBeInTheDocument();
    } finally {
      dispose();
    }
  });

  it("renders neither Overview nor Environment headings when summaryWidgets is empty and environment is {} or only has non-occupancy binary_sensors", async () => {
    const raw = makeBaseV1Config();
    const floors = raw.floors as Array<Record<string, unknown>>;
    floors[0].environment = {};
    floors[1].environment = {
      occupancyEntityIds: ["binary_sensor.test_front_door"],
    };

    const states = makeTestStates();
    states["binary_sensor.test_front_door"] = {
      entity_id: "binary_sensor.test_front_door",
      state: "on",
      attributes: { friendly_name: "Front Door", device_class: "door" },
    };

    const haClient = new FakeHaClient(states);
    const store = createDashboardStore(haClient, makeConfigLoader(raw));
    const dispose = await store.getState().initialize();

    try {
      render(
        <DashboardProvider store={store} haClient={haClient}>
          <SummarySlot />
        </DashboardProvider>,
      );

      // Floor 0 has environment: {} and no summaryWidgets -> renders nothing
      expect(screen.queryByRole("heading", { name: "Overview" })).not.toBeInTheDocument();
      expect(
        screen.queryByRole("heading", { name: /Environment/i }),
      ).not.toBeInTheDocument();

      // Floor 1 has only non-occupancy binary_sensor (device_class: "door") -> renders nothing
      act(() => {
        store.getState().setActiveFloor("upper");
      });
      expect(screen.queryByRole("heading", { name: "Overview" })).not.toBeInTheDocument();
      expect(
        screen.queryByRole("heading", { name: /Environment/i }),
      ).not.toBeInTheDocument();
    } finally {
      dispose();
    }
  });
});

describe("QuickControlTiles (#13)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("toggles switch and input_boolean optimistically and rolls back with toast on service rejection", async () => {
    const user = userEvent.setup();
    const raw = makeBaseV1Config();
    const haClient = new FakeHaClient(makeTestStates());
    haClient.setDeferredServiceCalls(true);
    const store = createDashboardStore(haClient, makeConfigLoader(raw));
    const dispose = await store.getState().initialize();

    try {
      render(
        <DashboardProvider store={store} haClient={haClient}>
          <QuickControlTiles />
          <ToastHost />
        </DashboardProvider>,
      );

      // 1) switch optimistic toggle -> confirm
      const coffeeBtn = screen.getByRole("button", { name: /Coffee Maker/i });
      expect(coffeeBtn).toHaveAttribute("aria-pressed", "false");
      await user.click(coffeeBtn);
      expect(coffeeBtn).toHaveAttribute("aria-pressed", "true");
      expect(coffeeBtn).toHaveAttribute("aria-busy", "true");
      expect(haClient.getServiceCalls()).toContainEqual({
        domain: "switch",
        service: "toggle",
        target: { entity_id: "switch.test_coffee_maker" },
      });

      act(() => {
        haClient.getPendingServiceCalls()[0]?.resolve();
      });
      expect(coffeeBtn).toHaveAttribute("aria-pressed", "true");
      expect(coffeeBtn).toHaveAttribute("aria-busy", "false");

      // 2) input_boolean optimistic toggle -> reject -> rollback + toast
      const guestBtn = screen.getByRole("button", { name: /Guest Mode/i });
      expect(guestBtn).toHaveAttribute("aria-pressed", "false");
      await user.click(guestBtn);
      expect(guestBtn).toHaveAttribute("aria-pressed", "true");
      expect(guestBtn).toHaveAttribute("aria-busy", "true");
      expect(haClient.getServiceCalls()).toContainEqual({
        domain: "input_boolean",
        service: "toggle",
        target: { entity_id: "input_boolean.test_guest_mode" },
      });

      await act(async () => {
        haClient.getPendingServiceCalls()[0]?.reject(new Error("Input boolean failed"));
        await Promise.resolve();
      });
      expect(await screen.findByRole("alert")).toHaveTextContent("Input boolean failed");
      expect(guestBtn).toHaveAttribute("aria-pressed", "false");
      expect(guestBtn).toHaveAttribute("aria-busy", "false");
    } finally {
      dispose();
    }
  });

  it("rolls back input_boolean optimistic toggle on domain timeout", async () => {
    vi.useFakeTimers();
    const raw = makeBaseV1Config();
    const haClient = new FakeHaClient(makeTestStates());
    haClient.setDeferredServiceCalls(true);
    const store = createDashboardStore(haClient, makeConfigLoader(raw));
    const dispose = await store.getState().initialize();

    try {
      render(
        <DashboardProvider store={store} haClient={haClient}>
          <QuickControlTiles />
          <ToastHost />
        </DashboardProvider>,
      );

      const guestBtn = screen.getByRole("button", { name: /Guest Mode/i });
      expect(guestBtn).toHaveAttribute("aria-pressed", "false");

      act(() => {
        guestBtn.click();
      });

      expect(guestBtn).toHaveAttribute("aria-pressed", "true");
      expect(guestBtn).toHaveAttribute("aria-busy", "true");

      act(() => {
        vi.advanceTimersByTime(3100);
      });

      expect(guestBtn).toHaveAttribute("aria-pressed", "false");
      expect(guestBtn).toHaveAttribute("aria-busy", "false");
      expect(screen.getByRole("alert")).toHaveTextContent(/did not confirm/i);
    } finally {
      dispose();
    }
  });

  it("triggers stateless script and scene with transient 'Triggered' feedback and no aria-pressed (and no Triggered on failure)", async () => {
    vi.useFakeTimers();
    const raw = makeBaseV1Config();
    const haClient = new FakeHaClient(makeTestStates());
    const store = createDashboardStore(haClient, makeConfigLoader(raw));
    const dispose = await store.getState().initialize();

    try {
      render(
        <DashboardProvider store={store} haClient={haClient}>
          <QuickControlTiles />
        </DashboardProvider>,
      );

      const scriptBtn = screen.getByRole("button", { name: /Goodnight Routine/i });
      const sceneBtn = screen.getByRole("button", { name: /Movie Night/i });
      expect(scriptBtn).not.toHaveAttribute("aria-pressed");
      expect(sceneBtn).not.toHaveAttribute("aria-pressed");

      await act(async () => {
        scriptBtn.click();
        await Promise.resolve();
      });

      expect(haClient.getServiceCalls()).toContainEqual({
        domain: "script",
        service: "turn_on",
        target: { entity_id: "script.test_goodnight" },
      });
      expect(scriptBtn).toHaveAttribute("data-triggered", "true");
      expect(within(scriptBtn).getByText("Triggered")).toBeInTheDocument();
      expect(scriptBtn).not.toHaveAttribute("aria-pressed");

      // Transient feedback clears automatically after timeout
      act(() => {
        vi.advanceTimersByTime(2000);
      });
      expect(scriptBtn).not.toHaveAttribute("data-triggered", "true");
      expect(within(scriptBtn).queryByText("Triggered")).not.toBeInTheDocument();

      // Simulate post-merge rejection contract (callEntityService returning false)
      const originalCall = store.getState().callEntityService;
      const failingCall = vi.fn(async () => false);
      act(() => {
        store.setState({
          callEntityService: failingCall,
        });
      });

      await act(async () => {
        sceneBtn.click();
        await Promise.resolve();
      });

      expect(failingCall).toHaveBeenCalledTimes(1);
      expect(sceneBtn).not.toHaveAttribute("data-triggered", "true");
      expect(within(sceneBtn).queryByText("Triggered")).not.toBeInTheDocument();

      act(() => {
        store.setState({ callEntityService: originalCall });
      });
    } finally {
      dispose();
    }
  });

  it("uses tile.label (not 'Control ...') on climate and cover tiles and dispatches openEntityControl", async () => {
    const user = userEvent.setup();
    const raw = makeBaseV1Config();
    const haClient = new FakeHaClient(makeTestStates());
    const store = createDashboardStore(haClient, makeConfigLoader(raw));
    const dispose = await store.getState().initialize();

    try {
      render(
        <DashboardProvider store={store} haClient={haClient}>
          <QuickControlTiles />
        </DashboardProvider>,
      );

      const acTile = screen.getByRole("button", { name: "Living AC" });
      const blindsTile = screen.getByRole("button", { name: "Living Blinds" });
      expect(screen.queryByRole("button", { name: /Control Living AC/i })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Control Living Blinds/i })).not.toBeInTheDocument();

      await user.click(acTile);
      expect(store.getState().activeModal).toEqual({
        entityId: "climate.test_living_ac",
        mode: "control",
      });

      await user.click(blindsTile);
      expect(store.getState().activeModal).toEqual({
        entityId: "cover.test_living_blinds",
        mode: "control",
      });
    } finally {
      dispose();
    }
  });

  it("prevents stale rapid-click 'Triggered' feedback when latest click rejects and isolates triggered state across floors sharing tile.id", async () => {
    vi.useFakeTimers();
    const raw = makeBaseV1Config();
    const floors = raw.floors as Array<Record<string, unknown>>;
    (floors[1].quickTiles as Array<Record<string, unknown>>).push({
      id: "tile-scene",
      entityId: "scene.test_upper_evening",
      label: "Upper Evening",
      kind: "scene",
    });

    const states = makeTestStates();
    states["scene.test_upper_evening"] = {
      entity_id: "scene.test_upper_evening",
      state: "scening",
      attributes: { friendly_name: "Upper Evening" },
    };

    const haClient = new FakeHaClient(states);
    haClient.setDeferredServiceCalls(true);
    const store = createDashboardStore(haClient, makeConfigLoader(raw));
    const dispose = await store.getState().initialize();

    try {
      render(
        <DashboardProvider store={store} haClient={haClient}>
          <QuickControlTiles />
        </DashboardProvider>,
      );

      // (a) Rapid double-click race: click 2 rejects, then click 1 resolves -> "Triggered" must NOT appear
      const sceneBtn = screen.getByRole("button", { name: /Movie Night/i });
      act(() => {
        sceneBtn.click();
        sceneBtn.click();
      });

      const pending = haClient.getPendingServiceCalls();
      expect(pending).toHaveLength(2);

      await act(async () => {
        pending[1]?.reject(new Error("Latest failed"));
        await Promise.resolve();
      });
      await act(async () => {
        pending[0]?.resolve();
        await Promise.resolve();
      });

      expect(sceneBtn).not.toHaveAttribute("data-triggered", "true");
      expect(within(sceneBtn).queryByText("Triggered")).not.toBeInTheDocument();

      // (b) Cross-floor tile.id isolation: trigger ground tile-scene ("Movie Night"), then switch to upper with same tile.id ("Upper Evening")
      const scriptBtn = screen.getByRole("button", { name: /Goodnight Routine/i });
      // Also test with tile-scene directly: click Movie Night and resolve
      act(() => {
        sceneBtn.click();
      });
      await act(async () => {
        haClient.getPendingServiceCalls()[0]?.resolve();
        await Promise.resolve();
      });
      expect(sceneBtn).toHaveAttribute("data-triggered", "true");
      expect(within(sceneBtn).getByText("Triggered")).toBeInTheDocument();
      expect(scriptBtn).not.toHaveAttribute("data-triggered", "true");

      // Switch to upper floor where tile-scene is "Upper Evening" -> must NOT inherit "Triggered"
      act(() => {
        store.getState().setActiveFloor("upper");
      });
      const upperSceneBtn = screen.getByRole("button", { name: /Upper Evening/i });
      expect(upperSceneBtn).not.toHaveAttribute("data-triggered", "true");
      expect(within(upperSceneBtn).queryByText("Triggered")).not.toBeInTheDocument();
    } finally {
      dispose();
    }
  });
});

describe("Demo Config & Safari 15.6 CSS Compatibility (#13)", () => {
  it("preserves 5 ground and 2 upper entities in DEMO_DASHBOARD_CONFIG while populating *.demo_* states for environment & quickTiles", () => {
    expect(DEMO_DASHBOARD_CONFIG.entities.filter((e) => e.floorId === "ground")).toHaveLength(5);
    expect(DEMO_DASHBOARD_CONFIG.entities.filter((e) => e.floorId === "upper")).toHaveLength(2);
    expect(() => DashboardConfigSchema.parse(DEMO_DASHBOARD_CONFIG)).not.toThrow();

    const demoPattern = /^[a-z_]+\.demo_[a-z0-9_]+$/;
    const states = createDemoInitialStates();
    const demoLoader = new DemoConfigLoader("/");
    const haClient = createDemoHaClient(demoLoader);
    expect(haClient.getStates()).toEqual(states);

    for (const floor of DEMO_DASHBOARD_CONFIG.floors) {
      expect(floor.environment).toBeDefined();
      expect(floor.quickTiles?.length).toBeGreaterThan(0);

      const envIds = [
        floor.environment?.temperatureEntityId,
        floor.environment?.humidityEntityId,
        floor.environment?.weatherEntityId,
        floor.environment?.powerEntityId,
        floor.environment?.energyEntityId,
        ...(floor.environment?.occupancyEntityIds ?? []),
      ].filter((id): id is string => typeof id === "string");

      for (const id of envIds) {
        expect(id).toMatch(demoPattern);
        expect(states[id]).toBeDefined();
      }

      for (const tile of floor.quickTiles ?? []) {
        expect(tile.entityId).toMatch(demoPattern);
        expect(states[tile.entityId]).toBeDefined();
      }
    }
  });

  it("passes Safari 15.6 CSS compatibility checks for SummaryTiles.module.css", async () => {
    const cssText = await readFrontendText("./SummaryTiles.module.css");
    expect(checkCssText(cssText, "SummaryTiles.module.css")).toEqual({
      ok: true,
      issues: [],
    });
  });
});
