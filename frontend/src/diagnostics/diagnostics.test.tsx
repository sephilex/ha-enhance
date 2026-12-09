import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { FakeHaClient } from "../adapters/fakeHaClient";
import { DiagnosticsBadge } from "../components/DiagnosticsBadge";
import { DiagnosticsDrawer } from "../components/DiagnosticsDrawer";
import { ModalHost } from "../components/ModalHost";
import { SchemaVersionBanner } from "../components/SchemaVersionBanner";
import type { ConfigLoader, ConnectionStatus, HaClientAdapter, HaEntityState } from "../contracts";
import { formatPinWarningBadge } from "../i18n/messages";
import { DashboardConfigSchema, type DashboardConfig } from "../schema/dashboardConfig";
import {
  SUPPORTED_SCHEMA_VERSION,
  parseDashboardConfigTolerant,
} from "../schema/tolerantConfig";
import { DashboardProvider } from "../state/DashboardContext";
import { createDashboardStore } from "../state/createDashboardStore";
import {
  detectMissingEntities,
  getEntityHealthStatus,
} from "./missingEntities";

function makeValidRawConfig(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    dashboard: {
      title: "Demo Smart Home",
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
      },
    ],
    entities: [
      {
        id: "ent-living-ceiling",
        entityId: "light.demo_living_ceiling",
        floorId: "ground",
        kind: "light",
        label: "Living Ceiling",
        quickControl: true,
        views: {
          v2d: { x: 0.32, y: 0.41 },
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
      {
        id: "ent-studio-desk",
        entityId: "light.demo_studio_desk",
        floorId: "upper",
        kind: "light",
        label: "Studio Desk",
        views: {
          v2d: { x: 0.65, y: 0.38 },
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

describe("Tolerant Dashboard Config Parser (#10)", () => {
  it("parses a valid v1 config cleanly with zero issues and no schema version warning", () => {
    const result = parseDashboardConfigTolerant(makeValidRawConfig());

    expect(result.schemaVersionWarning).toBeNull();
    expect(result.issues).toEqual([]);
    expect(result.config).not.toBeNull();
    expect(DashboardConfigSchema.safeParse(result.config).success).toBe(true);
    expect(result.config?.floors).toHaveLength(2);
    expect(result.config?.entities).toHaveLength(3);
  });

  it("never throws on null, primitives, or arrays and reports invalid_root", () => {
    for (const badRoot of [null, undefined, "raw-yaml", 42, true, ["ground"]]) {
      const result = parseDashboardConfigTolerant(badRoot);
      expect(result.config).toBeNull();
      expect(result.schemaVersionWarning).toBeNull();
      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.code).toBe("invalid_root");
      expect(result.issues[0]?.path).toBe("");
    }
  });

  it("drops malformed pins (bad coordinates, unknown kind) while preserving valid pins and strict schema validity", () => {
    const raw = makeValidRawConfig();
    const entities = [...(raw.entities as Record<string, unknown>[])];
    entities.push(
      {
        id: "ent-bad-coords",
        entityId: "light.test_bad_coords",
        floorId: "ground",
        kind: "light",
        label: "Bad Coords Light",
        views: { v2d: { x: 1.5, y: -0.2 } },
      },
      {
        id: "ent-bad-kind",
        entityId: "vacuum.test_bad_kind",
        floorId: "ground",
        kind: "vacuum",
        label: "Unknown Kind Vacuum",
      },
    );
    raw.entities = entities;

    const result = parseDashboardConfigTolerant(raw);

    expect(result.config).not.toBeNull();
    expect(DashboardConfigSchema.safeParse(result.config).success).toBe(true);
    expect(result.config?.entities.map((e) => e.entityId)).toEqual([
      "light.demo_living_ceiling",
      "climate.demo_living_ac",
      "light.demo_studio_desk",
    ]);
    expect(result.issues.filter((i) => i.code === "invalid_entity")).toHaveLength(2);
    expect(result.issues.some((i) => i.path === "entities[3]")).toBe(true);
    expect(result.issues.some((i) => i.path === "entities[4]")).toBe(true);
  });

  it("rejects duplicate entity id, duplicate HA entityId, and dangling entity floorId while keeping valid pins", () => {
    const raw = makeValidRawConfig();
    const entities = [...(raw.entities as Record<string, unknown>[])];
    entities.push(
      {
        id: "ent-living-ceiling",
        entityId: "light.test_duplicate_binding_id",
        floorId: "ground",
        kind: "light",
        label: "Dup Binding ID",
      },
      {
        id: "ent-dup-ha-id",
        entityId: "light.demo_living_ceiling",
        floorId: "ground",
        kind: "light",
        label: "Dup HA Entity ID",
      },
      {
        id: "ent-dangling-floor",
        entityId: "switch.test_dangling_floor",
        floorId: "attic",
        kind: "switch",
        label: "Attic Switch",
      },
    );
    raw.entities = entities;

    const result = parseDashboardConfigTolerant(raw);

    expect(result.config).not.toBeNull();
    expect(DashboardConfigSchema.safeParse(result.config).success).toBe(true);
    expect(result.config?.entities).toHaveLength(3);
    expect(result.issues.map((i) => i.code)).toEqual([
      "duplicate_entity_id",
      "duplicate_ha_entity_id",
      "dangling_entity_floor",
    ]);
  });

  it("drops malformed or dangling overlays while keeping valid overlays and floor intact", () => {
    const raw = makeValidRawConfig();
    const floors = raw.floors as Array<Record<string, unknown>>;
    const groundV2d = floors[0].v2d as Record<string, unknown>;
    const overlays = [...(groundV2d.overlays as Array<Record<string, unknown>>)];
    overlays.push(
      {
        id: "ov-bad-blend",
        entityId: "climate.demo_living_ac",
        image: "demo/bad.svg",
        cropX: 0,
        cropY: 0,
        width: 100,
        height: 100,
        sourceWidth: 1600,
        sourceHeight: 1000,
        blendMode: "multiply",
      },
      {
        id: "ov-living-ceiling",
        entityId: "climate.demo_living_ac",
        image: "demo/dup.svg",
        cropX: 0,
        cropY: 0,
        width: 100,
        height: 100,
        sourceWidth: 1600,
        sourceHeight: 1000,
      },
      {
        id: "ov-dangling-entity",
        entityId: "light.test_removed_entity",
        image: "demo/dangling.svg",
        cropX: 0,
        cropY: 0,
        width: 100,
        height: 100,
        sourceWidth: 1600,
        sourceHeight: 1000,
      },
    );
    groundV2d.overlays = overlays;

    const result = parseDashboardConfigTolerant(raw);

    expect(result.config).not.toBeNull();
    expect(DashboardConfigSchema.safeParse(result.config).success).toBe(true);
    expect(result.config?.floors[0]?.v2d.overlays).toHaveLength(1);
    expect(result.config?.floors[0]?.v2d.overlays?.[0]?.id).toBe("ov-living-ceiling");
    expect(result.issues.map((i) => i.code)).toEqual([
      "invalid_overlay",
      "duplicate_overlay_id",
      "dangling_overlay_entity",
    ]);
  });

  it("tolerates malformed summaryWidgets (invalid section or bad widgets) without failing the dashboard", () => {
    const badSection = makeValidRawConfig();
    badSection.summaryWidgets = "not-an-array";
    const sectionResult = parseDashboardConfigTolerant(badSection);
    expect(sectionResult.config).not.toBeNull();
    expect(DashboardConfigSchema.safeParse(sectionResult.config).success).toBe(true);
    expect(sectionResult.config?.summaryWidgets).toBeUndefined();
    expect(sectionResult.issues.map((i) => i.code)).toEqual(["invalid_summary_section"]);

    const badItems = makeValidRawConfig();
    badItems.summaryWidgets = [
      ...(badItems.summaryWidgets as Record<string, unknown>[]),
      { id: "", entityId: "sensor.test_bad", label: "Bad", kind: "sensor" },
      {
        id: "sum-dangling-floor",
        entityId: "sensor.test_other",
        label: "Attic Sensor",
        kind: "sensor",
        floorId: "attic",
      },
    ];
    const itemsResult = parseDashboardConfigTolerant(badItems);
    expect(itemsResult.config).not.toBeNull();
    expect(DashboardConfigSchema.safeParse(itemsResult.config).success).toBe(true);
    expect(itemsResult.config?.summaryWidgets).toHaveLength(1);
    expect(itemsResult.issues.map((i) => i.code)).toEqual([
      "invalid_summary_widget",
      "dangling_summary_floor",
    ]);
  });

  it("recovers from invalid dashboard metadata, unknown top-level keys, duplicate/invalid floors, and dangling defaultFloorId", () => {
    const raw = makeValidRawConfig();
    raw.extraTopLevel = { note: "future" };
    raw.dashboard = {
      title: "   ",
      defaultFloorId: "nonexistent",
      unexpectedKey: true,
    };
    const floors = raw.floors as Array<Record<string, unknown>>;
    floors.push(
      {
        id: "ground",
        name: "Duplicate Ground",
        order: 2,
        v2d: { baseImage: "demo/dup.svg", sourceWidth: 800, sourceHeight: 600 },
      },
      {
        id: "broken-floor",
        name: "Broken Floor",
        order: "second",
      },
    );

    const result = parseDashboardConfigTolerant(raw);

    expect(result.config).not.toBeNull();
    expect(DashboardConfigSchema.safeParse(result.config).success).toBe(true);
    expect(result.config?.dashboard).toEqual({ title: "HA Enhance" });
    expect(result.config?.floors).toHaveLength(2);
    expect(result.issues.map((i) => i.code)).toEqual(
      expect.arrayContaining([
        "unknown_top_level_key",
        "invalid_dashboard_metadata",
        "duplicate_floor_id",
        "invalid_floor",
      ]),
    );
  });

  it("handles unknown schemaVersion with compatible floors by preserving valid floors/pins and raising schemaVersionWarning", () => {
    const raw = makeValidRawConfig();
    raw.schemaVersion = 99;

    const resultEn = parseDashboardConfigTolerant(raw, "en");
    expect(SUPPORTED_SCHEMA_VERSION).toBe(1);
    expect(resultEn.schemaVersionWarning).toEqual({
      found: 99,
      expected: 1,
      message: expect.stringContaining("99"),
    });
    expect(resultEn.issues).toHaveLength(1);
    expect(resultEn.issues[0]?.code).toBe("unsupported_schema_version");
    expect(resultEn.config).not.toBeNull();
    expect(resultEn.config?.schemaVersion).toBe(1);
    expect(DashboardConfigSchema.safeParse(resultEn.config).success).toBe(true);

    const resultZh = parseDashboardConfigTolerant(raw, "zh-CN");
    expect(resultZh.schemaVersionWarning?.message).toContain("99");
    expect(resultZh.schemaVersionWarning?.message).toContain("1");
    expect(resultZh.schemaVersionWarning?.message).not.toBe(
      resultEn.schemaVersionWarning?.message,
    );
  });

  it("returns config: null while preserving schemaVersionWarning when schemaVersion is unknown and zero valid floors exist", () => {
    const raw = {
      schemaVersion: 99,
      dashboard: { title: "Broken Home" },
      floors: [{ id: "bad", name: "Bad Floor" }],
      entities: [],
    };

    const result = parseDashboardConfigTolerant(raw, "en");

    expect(result.config).toBeNull();
    expect(result.schemaVersionWarning).toEqual({
      found: 99,
      expected: 1,
      message: expect.stringContaining("99"),
    });
    expect(result.issues.map((i) => i.code)).toEqual([
      "unsupported_schema_version",
      "invalid_floor",
    ]);
  });

  it("handles non-array entities section by falling back to empty entities list", () => {
    const raw = makeValidRawConfig();
    raw.entities = { bad: true };

    const result = parseDashboardConfigTolerant(raw);

    expect(result.config).not.toBeNull();
    expect(DashboardConfigSchema.safeParse(result.config).success).toBe(true);
    expect(result.config?.entities).toEqual([]);
    expect(result.issues.some((i) => i.code === "invalid_entities_section")).toBe(true);
    expect(result.issues.some((i) => i.code === "dangling_overlay_entity")).toBe(true);
  });

  it("never throws even when schemaVersion is a circular or throwing object", () => {
    const raw = makeValidRawConfig();
    const pathological: Record<string, unknown> = {
      toString() {
        throw new Error("boom");
      },
    };
    pathological.self = pathological;
    raw.schemaVersion = pathological;

    const result = parseDashboardConfigTolerant(raw, "en");
    expect(result.config).not.toBeNull();
    expect(result.schemaVersionWarning?.expected).toBe(1);
    expect(result.schemaVersionWarning?.message).toContain("[unserializable]");
  });
});

describe("Missing & Unavailable Entity Detection (#10)", () => {
  const validConfig = parseDashboardConfigTolerant(makeValidRawConfig()).config as DashboardConfig;

  it("returns ok / empty diagnostics before initial HA entity snapshot arrives", () => {
    expect(getEntityHealthStatus("light.demo_living_ceiling", {}, false)).toBe("ok");
    expect(detectMissingEntities(validConfig, {}, false, "en")).toEqual([]);
  });

  it("detects missing entities, unavailable entities, and uncovered summaryWidgets after snapshot", () => {
    const configWithExtraWidget: DashboardConfig = {
      ...validConfig,
      summaryWidgets: [
        ...(validConfig.summaryWidgets ?? []),
        {
          id: "sum-outdoor-temp",
          entityId: "sensor.demo_outdoor_temp",
          label: "Outdoor Temp",
          kind: "sensor",
        },
        {
          id: "sum-living-ac-dup",
          entityId: "climate.demo_living_ac",
          label: "Living AC Duplicate Widget",
          kind: "climate",
          floorId: "ground",
        },
      ],
    };

    const confirmedEntities: Record<string, HaEntityState> = {
      "light.demo_living_ceiling": {
        entity_id: "light.demo_living_ceiling",
        state: "on",
        attributes: {},
      },
      "climate.demo_living_ac": {
        entity_id: "climate.demo_living_ac",
        state: "unavailable",
        attributes: {},
      },
      // light.demo_studio_desk intentionally missing
      // sensor.demo_outdoor_temp intentionally missing
    };

    expect(getEntityHealthStatus("light.demo_living_ceiling", confirmedEntities, true)).toBe("ok");
    expect(getEntityHealthStatus("climate.demo_living_ac", confirmedEntities, true)).toBe(
      "unavailable",
    );
    expect(getEntityHealthStatus("light.demo_studio_desk", confirmedEntities, true)).toBe(
      "missing",
    );

    const diagnosticsEn = detectMissingEntities(
      configWithExtraWidget,
      confirmedEntities,
      true,
      "en",
    );

    expect(diagnosticsEn).toEqual([
      {
        entityId: "climate.demo_living_ac",
        label: "Living AC",
        floorId: "ground",
        status: "unavailable",
        source: "entity",
        message: expect.stringContaining("climate.demo_living_ac"),
      },
      {
        entityId: "light.demo_studio_desk",
        label: "Studio Desk",
        floorId: "upper",
        status: "missing",
        source: "entity",
        message: expect.stringContaining("light.demo_studio_desk"),
      },
      {
        entityId: "sensor.demo_outdoor_temp",
        label: "Outdoor Temp",
        status: "missing",
        source: "summaryWidget",
        message: expect.stringContaining("sensor.demo_outdoor_temp"),
      },
    ]);

    const diagnosticsZh = detectMissingEntities(
      configWithExtraWidget,
      confirmedEntities,
      true,
      "zh-CN",
    );
    expect(diagnosticsZh).toHaveLength(3);
    expect(diagnosticsZh[0]?.message).not.toBe(diagnosticsEn[0]?.message);
    expect(diagnosticsZh[1]?.message).toContain("未找到");

    expect(
      formatPinWarningBadge(
        {
          entityId: "light.demo_studio_desk",
          label: "Studio Desk",
          status: "missing",
        },
        "en",
      ),
    ).toContain("missing");
    expect(
      formatPinWarningBadge(
        {
          entityId: "climate.demo_living_ac",
          label: "Living AC",
          status: "unavailable",
        },
        "zh-CN",
      ),
    ).toContain("不可用");
  });
});

describe("Dashboard Store Diagnostics Integration (#10)", () => {
  it("loads raw config via loadRawConfig(), tolerates broken pin + unknown schemaVersion, and re-localizes diagnostics on setLocale()", async () => {
    const raw = makeValidRawConfig();
    raw.schemaVersion = 99;
    (raw.entities as Array<Record<string, unknown>>).push({
      id: "ent-bad-pin",
      entityId: "light.test_bad_pin",
      floorId: "ground",
      kind: "light",
      label: "Broken Pin",
      views: { v2d: { x: 2.5, y: 0.5 } },
    });

    const configLoader: ConfigLoader = {
      async loadConfig() {
        throw new Error("Strict loadConfig should not be called when loadRawConfig exists");
      },
      async loadRawConfig() {
        return raw;
      },
      resolveAssetUrl(rel) {
        return `/${rel}`;
      },
    };

    const haClient = new FakeHaClient({
      "light.demo_living_ceiling": {
        entity_id: "light.demo_living_ceiling",
        state: "on",
        attributes: {},
      },
      "climate.demo_living_ac": {
        entity_id: "climate.demo_living_ac",
        state: "cool",
        attributes: {},
      },
      "light.demo_studio_desk": {
        entity_id: "light.demo_studio_desk",
        state: "off",
        attributes: {},
      },
    });

    const store = createDashboardStore(haClient, configLoader, { locale: "en" });
    const dispose = await store.getState().initialize();

    const state = store.getState();
    expect(state.loading).toBe(false);
    expect(state.error).toBeNull();
    expect(state.config).not.toBeNull();
    expect(state.config?.entities).toHaveLength(3);
    expect(state.schemaVersionWarning?.found).toBe(99);
    expect(state.configDiagnostics.map((d) => d.code)).toEqual([
      "unsupported_schema_version",
      "invalid_entity",
    ]);
    expect(state.hasEntitySnapshot).toBe(true);
    expect(state.diagnosticsOpen).toBe(false);

    const enWarning = state.schemaVersionWarning?.message;
    const enIssueMsg = state.configDiagnostics[1]?.message;

    store.getState().setLocale("zh-CN");
    const zhState = store.getState();
    expect(zhState.locale).toBe("zh-CN");
    expect(zhState.schemaVersionWarning?.message).not.toBe(enWarning);
    expect(zhState.configDiagnostics[1]?.message).not.toBe(enIssueMsg);
    expect(zhState.schemaVersionWarning?.message).toContain("99");

    store.getState().openDiagnostics();
    expect(store.getState().diagnosticsOpen).toBe(true);
    store.getState().toggleDiagnostics();
    expect(store.getState().diagnosticsOpen).toBe(false);
    store.getState().toggleDiagnostics();
    expect(store.getState().diagnosticsOpen).toBe(true);
    store.getState().closeDiagnostics();
    expect(store.getState().diagnosticsOpen).toBe(false);

    dispose();
  });

  it("sets config: null and error while keeping schemaVersionWarning & configDiagnostics when zero valid floors exist", async () => {
    const configLoader: ConfigLoader = {
      async loadConfig() {
        throw new Error("not used");
      },
      async loadRawConfig() {
        return {
          schemaVersion: 99,
          dashboard: { title: "Broken" },
          floors: [],
          entities: [],
        };
      },
      resolveAssetUrl(rel) {
        return rel;
      },
    };
    const haClient = new FakeHaClient();
    const store = createDashboardStore(haClient, configLoader);
    const dispose = await store.getState().initialize();

    const state = store.getState();
    expect(state.loading).toBe(false);
    expect(state.config).toBeNull();
    expect(state.schemaVersionWarning?.found).toBe(99);
    expect(state.configDiagnostics.map((d) => d.code)).toEqual([
      "unsupported_schema_version",
      "invalid_floors_section",
    ]);
    expect(state.error).toContain("99");

    dispose();
  });

  it("keeps hasEntitySnapshot false across connect() until the first entity snapshot arrives", async () => {
    const validRaw = makeValidRawConfig() as unknown as DashboardConfig;
    const configLoader: ConfigLoader = {
      async loadConfig() {
        return validRaw;
      },
      resolveAssetUrl(rel) {
        return rel;
      },
    };

    let resolveConnect!: () => void;
    let notifyConnectCalled!: () => void;
    const connectCalled = new Promise<void>((resolve) => {
      notifyConnectCalled = resolve;
    });
    let status: ConnectionStatus = "disconnected";
    const connectionListeners = new Set<(next: ConnectionStatus) => void>();
    const entityListeners = new Set<(states: Record<string, HaEntityState>) => void>();

    const delayedClient: HaClientAdapter = {
      connect() {
        status = "connecting";
        connectionListeners.forEach((cb) => cb(status));
        return new Promise<void>((resolve) => {
          resolveConnect = () => {
            status = "connected";
            connectionListeners.forEach((cb) => cb(status));
            resolve();
          };
          notifyConnectCalled();
        });
      },
      async disconnect() {
        status = "disconnected";
      },
      getConnectionStatus() {
        return status;
      },
      subscribeEntities(cb) {
        // Simulates LiveHaClient: waits for first HA WebSocket state frame after connect()
        entityListeners.add(cb);
        return () => {
          entityListeners.delete(cb);
        };
      },
      subscribeConnection(cb) {
        connectionListeners.add(cb);
        cb(status);
        return () => {
          connectionListeners.delete(cb);
        };
      },
      async callService() {},
      async getCameraCapabilities() {
        return { snapshotUrl: "", streamTypes: ["snapshot"] };
      },
    };

    const store = createDashboardStore(delayedClient, configLoader);
    const initPromise = store.getState().initialize();

    await connectCalled;
    expect(store.getState().hasEntitySnapshot).toBe(false);
    expect(
      detectMissingEntities(
        store.getState().config,
        store.getState().confirmedEntities,
        store.getState().hasEntitySnapshot,
      ),
    ).toEqual([]);

    // Connect resolves before the initial entity snapshot arrives -> still NO missing flash
    resolveConnect();
    const dispose = await initPromise;

    expect(store.getState().connectionStatus).toBe("connected");
    expect(store.getState().hasEntitySnapshot).toBe(false);
    expect(
      detectMissingEntities(
        store.getState().config,
        store.getState().confirmedEntities,
        store.getState().hasEntitySnapshot,
      ),
    ).toEqual([]);

    // Initial HA snapshot arrives (even empty {}) -> missing entities are now detected accurately
    entityListeners.forEach((cb) => cb({}));
    expect(store.getState().hasEntitySnapshot).toBe(true);
    const missing = detectMissingEntities(
      store.getState().config,
      store.getState().confirmedEntities,
      store.getState().hasEntitySnapshot,
    );
    expect(missing).toHaveLength(3);

    dispose();
  });
});

describe("Diagnostics UI Components (SchemaVersionBanner, DiagnosticsBadge, DiagnosticsDrawer) (#10)", () => {
  function makeHealthyStates(): Record<string, HaEntityState> {
    return {
      "light.demo_living_ceiling": {
        entity_id: "light.demo_living_ceiling",
        state: "on",
        attributes: {},
      },
      "climate.demo_living_ac": {
        entity_id: "climate.demo_living_ac",
        state: "cool",
        attributes: {},
      },
      "light.demo_studio_desk": {
        entity_id: "light.demo_studio_desk",
        state: "off",
        attributes: {},
      },
    };
  }

  it("hides SchemaVersionBanner, DiagnosticsBadge, and DiagnosticsDrawer when config is valid and all entities are healthy, keeping ModalHost dialog count at 1", async () => {
    const validRaw = makeValidRawConfig();
    const configLoader: ConfigLoader = {
      async loadConfig() {
        return validRaw as unknown as DashboardConfig;
      },
      async loadRawConfig() {
        return validRaw;
      },
      resolveAssetUrl: (rel) => `/${rel}`,
    };
    const haClient = new FakeHaClient(makeHealthyStates());
    const store = createDashboardStore(haClient, configLoader, { locale: "en" });
    const dispose = await store.getState().initialize();

    render(
      <DashboardProvider store={store} haClient={haClient}>
        <SchemaVersionBanner />
        <DiagnosticsBadge />
        <DiagnosticsDrawer />
        <ModalHost />
      </DashboardProvider>,
    );

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Diagnostics/i })).not.toBeInTheDocument();
    expect(document.querySelectorAll("dialog")).toHaveLength(1);

    act(() => {
      store.getState().openDiagnostics();
    });

    const dialog = screen.getByRole("dialog");
    expect(document.querySelectorAll("dialog")).toHaveLength(2);
    expect(
      within(dialog).getByText("No configuration or entity diagnostics detected."),
    ).toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(document.querySelectorAll("dialog")).toHaveLength(1);

    dispose();
  });

  it("renders SchemaVersionBanner and DiagnosticsBadge for unsupported schemaVersion, config issues, and missing/unavailable entities; opens drawer and restores focus", async () => {
    const user = userEvent.setup();
    const raw = makeValidRawConfig();
    raw.schemaVersion = 99;
    (raw.entities as Array<Record<string, unknown>>).push({
      id: "ent-bad-pin",
      entityId: "light.test_bad_pin",
      floorId: "ground",
      kind: "light",
      label: "Broken Pin",
      views: { v2d: { x: 1.4, y: 0.2 } },
    });

    const configLoader: ConfigLoader = {
      async loadConfig() {
        throw new Error("should use loadRawConfig");
      },
      async loadRawConfig() {
        return raw;
      },
      resolveAssetUrl: (rel) => `/${rel}`,
    };

    const states = makeHealthyStates();
    delete states["light.demo_studio_desk"]; // missing
    states["climate.demo_living_ac"] = {
      entity_id: "climate.demo_living_ac",
      state: "unavailable",
      attributes: {},
    };

    const haClient = new FakeHaClient(states);
    const store = createDashboardStore(haClient, configLoader, { locale: "en" });
    const dispose = await store.getState().initialize();

    render(
      <DashboardProvider store={store} haClient={haClient}>
        <SchemaVersionBanner />
        <DiagnosticsBadge />
        <DiagnosticsDrawer />
      </DashboardProvider>,
    );

    const banner = screen.getByRole("alert");
    expect(banner).toHaveTextContent("99");
    expect(banner).toHaveTextContent("1");
    const inspectBtn = within(banner).getByRole("button", { name: "Inspect diagnostics" });

    // Config issues: unsupported_schema_version + invalid_entity (2)
    // Missing/unavailable entities: climate.demo_living_ac + light.demo_studio_desk (2) -> total 4
    const badge = screen.getByRole("button", { name: /Diagnostics.*4/i });
    expect(badge).toHaveAttribute("aria-haspopup", "dialog");
    expect(badge).toHaveAttribute("aria-expanded", "false");

    await user.click(badge);

    expect(badge).toHaveAttribute("aria-expanded", "true");
    const dialog = screen.getByRole("dialog") as HTMLDialogElement;
    expect(dialog.tagName).toBe("DIALOG");
    expect(dialog).toHaveAttribute("open");
    expect(dialog).toHaveAttribute("closedby", "any");
    expect(dialog).not.toHaveAttribute("role");
    expect(dialog).not.toHaveAttribute("aria-modal");

    const headingId = dialog.getAttribute("aria-labelledby");
    expect(headingId).toBeTruthy();
    const heading = within(dialog).getByRole("heading", { level: 1, name: "Dashboard Diagnostics" });
    expect(heading).toHaveAttribute("id", headingId);

    // Displays schema version warning, config issues (code + path + message), and missing/unavailable entities
    expect(within(dialog).getByText("unsupported_schema_version")).toBeInTheDocument();
    expect(within(dialog).getByText("invalid_entity")).toBeInTheDocument();
    expect(within(dialog).getByText("entities[3]")).toBeInTheDocument();
    expect(within(dialog).getByText("Studio Desk")).toBeInTheDocument();
    expect(within(dialog).getByText("light.demo_studio_desk")).toBeInTheDocument();
    expect(within(dialog).getByText("Living AC")).toBeInTheDocument();
    expect(within(dialog).getByText("climate.demo_living_ac")).toBeInTheDocument();
    expect(within(dialog).getByText("Missing")).toBeInTheDocument();
    expect(within(dialog).getByText("Unavailable")).toBeInTheDocument();

    // Escape closes and restores focus to badge
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(badge).toHaveFocus();
    expect(badge).toHaveAttribute("aria-expanded", "false");

    // Re-open from SchemaVersionBanner button and test Safari backdrop click fallback
    await user.click(inspectBtn);
    const reopened = screen.getByRole("dialog") as HTMLDialogElement;
    vi.spyOn(reopened, "getBoundingClientRect").mockReturnValue({
      left: 100,
      top: 100,
      right: 500,
      bottom: 500,
      width: 400,
      height: 400,
      x: 100,
      y: 100,
      toJSON: () => ({}),
    });

    // Drag from inside dialog to outside must NOT close
    fireEvent.pointerDown(reopened, { clientX: 250, clientY: 250 });
    fireEvent.pointerUp(reopened, { clientX: 20, clientY: 20 });
    expect(screen.getByRole("dialog")).toHaveAttribute("open");

    // Outside click dismisses and restores focus to inspectBtn
    fireEvent.pointerDown(reopened, { clientX: 20, clientY: 20 });
    fireEvent.pointerUp(reopened, { clientX: 25, clientY: 25 });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(inspectBtn).toHaveFocus();

    // Switch locale to zh-CN and verify localized UI labels & messages
    act(() => {
      store.getState().setLocale("zh-CN");
    });
    expect(screen.getByRole("button", { name: "查看诊断" })).toBeInTheDocument();
    const zhBadge = screen.getByRole("button", { name: /诊断：4 个问题/ });
    await user.click(zhBadge);
    const zhDialog = screen.getByRole("dialog");
    expect(within(zhDialog).getByRole("heading", { level: 1, name: "仪表盘诊断" })).toBeInTheDocument();
    expect(within(zhDialog).getByText("缺失")).toBeInTheDocument();
    expect(within(zhDialog).getByText("不可用")).toBeInTheDocument();

    await user.click(within(zhDialog).getByRole("button", { name: "关闭" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // Re-open and close programmatically via store action -> unmounts dialog and restores focus
    await user.click(zhBadge);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    act(() => {
      store.getState().closeDiagnostics();
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(zhBadge).toHaveFocus();

    dispose();
  });

  it("updates DiagnosticsBadge dynamically when live HA state transitions to unavailable and back", async () => {
    const validRaw = makeValidRawConfig();
    const configLoader: ConfigLoader = {
      async loadConfig() {
        return validRaw as unknown as DashboardConfig;
      },
      async loadRawConfig() {
        return validRaw;
      },
      resolveAssetUrl: (rel) => `/${rel}`,
    };
    const haClient = new FakeHaClient(makeHealthyStates());
    const store = createDashboardStore(haClient, configLoader, { locale: "en" });
    const dispose = await store.getState().initialize();

    render(
      <DashboardProvider store={store} haClient={haClient}>
        <DiagnosticsBadge />
      </DashboardProvider>,
    );

    expect(screen.queryByRole("button")).not.toBeInTheDocument();

    act(() => {
      haClient.setEntityState("light.demo_living_ceiling", {
        entity_id: "light.demo_living_ceiling",
        state: "unavailable",
        attributes: {},
      });
    });

    expect(screen.getByRole("button", { name: "Diagnostics: 1 issue" })).toBeInTheDocument();

    act(() => {
      haClient.setEntityState("light.demo_living_ceiling", {
        entity_id: "light.demo_living_ceiling",
        state: "on",
        attributes: {},
      });
    });

    expect(screen.queryByRole("button")).not.toBeInTheDocument();

    dispose();
  });
});
