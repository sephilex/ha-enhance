import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { FakeHaClient } from "./adapters/fakeHaClient";
import type { ConfigLoader, ConnectionStatus, HaClientAdapter, HaEntityState } from "./contracts";
import { DEMO_DASHBOARD_CONFIG, createDemoInitialStates } from "./demo/demoConfig";
import { DemoConfigLoader, createDemoHaClient } from "./demo/demoConfigLoader";

async function readFrontendText(relativeFromThisTest: string): Promise<string> {
  const fs = (await import(/* @vite-ignore */ ["node", "fs"].join(":"))) as {
    readFileSync(path: URL, encoding: "utf8"): string;
  };
  return fs.readFileSync(new URL(relativeFromThisTest, import.meta.url), "utf8");
}

function installMatchMediaMock(initialPortrait: boolean) {
  let portrait = initialPortrait;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  const originalMatchMedia = window.matchMedia;

  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: portrait,
      media: query,
      onchange: null,
      addEventListener: (_event: string, listener: (e: MediaQueryListEvent) => void) => {
        listeners.add(listener);
      },
      removeEventListener: (_event: string, listener: (e: MediaQueryListEvent) => void) => {
        listeners.delete(listener);
      },
      addListener: (listener: (e: MediaQueryListEvent) => void) => {
        listeners.add(listener);
      },
      removeListener: (listener: (e: MediaQueryListEvent) => void) => {
        listeners.delete(listener);
      },
      dispatchEvent: () => true,
    })),
  });

  return {
    setPortrait(next: boolean) {
      portrait = next;
      const evt = { matches: portrait, media: "" } as MediaQueryListEvent;
      for (const listener of listeners) {
        listener(evt);
      }
    },
    restore() {
      Object.defineProperty(window, "matchMedia", {
        writable: true,
        configurable: true,
        value: originalMatchMedia,
      });
    },
  };
}

function createFaultyIntegrationLoader(rawPayload: unknown): ConfigLoader {
  const baseLoader = new DemoConfigLoader("/");
  return {
    async loadConfig() {
      return DEMO_DASHBOARD_CONFIG;
    },
    async loadRawConfig() {
      return rawPayload;
    },
    resolveAssetUrl(relativePath: string) {
      return baseLoader.resolveAssetUrl(relativePath);
    },
  };
}

describe("Batch 1B full integration (#6 + #8 + #9 + #10)", () => {
  let restoreMatchMedia: (() => void) | null = null;

  afterEach(() => {
    restoreMatchMedia?.();
    restoreMatchMedia = null;
    vi.restoreAllMocks();
  });

  it("renders valid floors/pins/overlays alongside schema banner, missing-entity pin badges, and diagnostics drawer", async () => {
    const user = userEvent.setup();
    const rawPayload = {
      schemaVersion: 2,
      dashboard: DEMO_DASHBOARD_CONFIG.dashboard,
      floors: DEMO_DASHBOARD_CONFIG.floors,
      entities: [
        ...DEMO_DASHBOARD_CONFIG.entities,
        // Malformed pin (out-of-bounds x coordinate)
        {
          id: "bad-pin-coords",
          entityId: "light.demo_bad_pin",
          floorId: "ground",
          kind: "light",
          label: "Broken Pin",
          views: { v2d: { x: 1.8, y: 0.4 } },
        },
        // Valid pin whose entity is missing from live HA state
        {
          id: "missing-ha-pin",
          entityId: "light.demo_missing_hall",
          floorId: "ground",
          kind: "light",
          label: "Missing Hall",
          quickControl: true,
          views: { v2d: { x: 0.55, y: 0.55 } },
        },
      ],
      summaryWidgets: [
        ...(DEMO_DASHBOARD_CONFIG.summaryWidgets ?? []),
        {
          id: "bad-summary",
          entityId: "",
          label: "Bad Summary",
          kind: "sensor",
        },
      ],
    };

    const initialStates = createDemoInitialStates();
    // Mark Kitchen Island as off initially and Living Blinds unavailable
    initialStates["cover.demo_living_blinds"] = {
      entity_id: "cover.demo_living_blinds",
      state: "unavailable",
      attributes: { friendly_name: "Living Blinds" },
    };

    const configLoader = createFaultyIntegrationLoader(rawPayload);
    const haClient = new FakeHaClient(initialStates, {
      initialStatus: "disconnected",
      autoApply: true,
    });

    render(<App haClient={haClient} configLoader={configLoader} locale="zh-CN" />);

    // 1) Localized schemaVersion warning banner appears without crashing
    expect(
      await screen.findByText(/不支持的配置架构版本/),
    ).toBeInTheDocument();
    expect(screen.getByText(/schemaVersion=2/)).toBeInTheDocument();

    // 2) Broken pin is dropped while valid pins and cropped overlays render cleanly
    const main = screen.getByRole("main");
    expect(within(main).queryByRole("button", { name: /Broken Pin/i })).not.toBeInTheDocument();

    const livingCeilingOverlay = main.querySelector(
      '[data-overlay-entity="light.demo_living_ceiling"]',
    ) as HTMLImageElement | null;
    expect(livingCeilingOverlay).not.toBeNull();
    expect(livingCeilingOverlay?.style.mixBlendMode).toBe("screen");

    // 3) Missing & unavailable entities surface warning badges without crashing or breaking healthy pins
    const missingPin = within(main).getByRole("button", { name: /Missing Hall/i });
    expect(missingPin).toHaveAttribute("data-entity-health", "missing");
    expect(missingPin).not.toHaveAttribute("aria-pressed");
    expect(within(missingPin).getByText("HA 中缺失")).toBeInTheDocument();

    const unavailablePin = within(main).getByRole("button", { name: /Living Blinds/i });
    expect(unavailablePin).toHaveAttribute("data-entity-health", "unavailable");
    expect(unavailablePin).not.toHaveAttribute("aria-pressed");
    expect(within(unavailablePin).getByText("不可用")).toBeInTheDocument();

    // Sidebar quick controls also surface missing/unavailable badges cleanly
    const sidebar = screen.getByRole("complementary");
    expect(within(sidebar).getByText("HA 中缺失")).toBeInTheDocument();

    // Clicking missing pin opens inspection safely without emitting a blind light toggle
    const callsBeforeMissingClick = haClient.getServiceCalls().length;
    await user.click(missingPin);
    expect(haClient.getServiceCalls()).toHaveLength(callsBeforeMissingClick);
    const entityDialog = screen.getByRole("dialog");
    expect(within(entityDialog).getByRole("heading", { level: 1, name: "Missing Hall" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // Healthy sibling pin still toggles cleanly and mounts cropped overlay
    const kitchenPin = within(main).getByRole("button", { name: /Kitchen Island/i });
    expect(kitchenPin).toHaveAttribute("aria-pressed", "false");
    await user.click(kitchenPin);
    expect(kitchenPin).toHaveAttribute("aria-pressed", "true");
    expect(
      main.querySelector('[data-overlay-entity="light.demo_kitchen_island"]'),
    ).not.toBeNull();

    // 4) Diagnostics badge shows accurate count (schemaVersion + bad pin + bad summary + missing + unavailable = 5)
    const diagBadge = screen.getByRole("button", { name: /诊断：5 个问题/ });
    expect(diagBadge).toHaveAttribute("aria-expanded", "false");
    await user.click(diagBadge);

    const diagDialog = screen.getByRole("dialog");
    expect(within(diagDialog).getByRole("heading", { level: 1, name: "仪表盘诊断" })).toBeInTheDocument();
    expect(within(diagDialog).getByText("light.demo_missing_hall")).toBeInTheDocument();
    expect(within(diagDialog).getByText("cover.demo_living_blinds")).toBeInTheDocument();
    expect(within(diagDialog).getByText(/invalid_entity/)).toBeInTheDocument();
    expect(within(diagDialog).getByText(/invalid_summary_widget/)).toBeInTheDocument();

    await user.click(within(diagDialog).getByRole("button", { name: "关闭" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("synchronizes portrait top pills, bottom drawer, zoom reset, and image unmounting across floor switches", async () => {
    const mm = installMatchMediaMock(true);
    restoreMatchMedia = mm.restore;
    const user = userEvent.setup();
    const configLoader = new DemoConfigLoader("/");
    const haClient = createDemoHaClient(configLoader);

    render(<App haClient={haClient} configLoader={configLoader} />);

    expect(
      await screen.findByRole("heading", { level: 1, name: "HA Enhance Demo" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();

    const main = screen.getByRole("main");
    const groundBaseImg = within(main).getByRole("img", { name: "Ground Floor floorplan" });
    const groundOverlayImg = main.querySelector(
      '[data-overlay-entity="light.demo_living_ceiling"]',
    ) as HTMLImageElement | null;
    expect(groundOverlayImg).not.toBeNull();

    // Zoom in via viewport controls in portrait mode
    await user.click(within(main).getByRole("button", { name: "Zoom in" }));
    const transformLayer = screen.getByTestId("floorplan-transform-layer");
    expect(Number(transformLayer.getAttribute("data-zoom-scale"))).toBeGreaterThan(1);

    // Switch floor via portrait top pill bar
    const floorNav = screen.getByRole("navigation", { name: "Floors" });
    await user.click(within(floorNav).getByRole("button", { name: "Upper Floor" }));

    // 1) Old floor base & overlay <img> elements are unmounted
    expect(groundBaseImg.isConnected).toBe(false);
    expect(groundOverlayImg?.isConnected).toBe(false);
    expect(
      within(main).getByRole("img", { name: "Upper Floor floorplan" }),
    ).toBeInTheDocument();

    // 2) Local 2D viewport zoom resets to 1 on floor switch
    expect(screen.getByTestId("floorplan-transform-layer")).toHaveAttribute("data-zoom-scale", "1");

    // 3) Portrait bottom drawer reflects Upper Floor devices
    const drawerToggle = screen.getByRole("button", { name: /Quick Controls/i });
    await user.click(drawerToggle);
    expect(screen.getByRole("heading", { level: 2, name: "Upper Floor Devices" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /toggle Studio Desk/i })).toBeInTheDocument();

    // 4) Switching back to landscape keeps Upper Floor active across sidebar and viewport
    act(() => {
      mm.setPortrait(false);
    });
    const sidebar = screen.getByRole("complementary");
    expect(within(sidebar).getByRole("button", { name: "Upper Floor" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(within(main).getByRole("img", { name: "Upper Floor floorplan" })).toBeInTheDocument();
  });

  it("renders SchemaVersionBanner in-flow in portrait mode without overlapping top bar, and prevents startup missing-entity flash on delayed snapshots", async () => {
    const mm = installMatchMediaMock(true);
    restoreMatchMedia = mm.restore;

    const schemaBannerCssRaw = await readFrontendText("./components/SchemaVersionBanner.module.css");
    expect(schemaBannerCssRaw).not.toMatch(/position\s*:\s*fixed/i);

    const entityListeners = new Set<(states: Record<string, HaEntityState>) => void>();
    const connectionListeners = new Set<(status: ConnectionStatus) => void>();
    let status: ConnectionStatus = "disconnected";

    const delayedHaClient: HaClientAdapter = {
      async connect() {
        status = "connected";
        connectionListeners.forEach((cb) => cb(status));
      },
      async disconnect() {
        status = "disconnected";
      },
      getConnectionStatus() {
        return status;
      },
      subscribeEntities(cb) {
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

    const configLoader = createFaultyIntegrationLoader({
      ...DEMO_DASHBOARD_CONFIG,
      schemaVersion: 2,
    });

    render(<App haClient={delayedHaClient} configLoader={configLoader} locale="en" />);

    const banner = await screen.findByRole("alert");
    expect(banner).toHaveTextContent(/Unsupported config schemaVersion 2/);
    expect(banner.closest('[data-layout-mode="portrait"]')).not.toBeNull();

    // Before first HA snapshot arrives, pins do not flash "Missing in HA"
    const main = screen.getByRole("main");
    const livingCeilingPin = within(main).getByRole("button", { name: /Living Ceiling/i });
    expect(livingCeilingPin).toHaveAttribute("data-entity-health", "ok");
    // Only the unsupported_schema_version config diagnostic (1) is counted before snapshot arrives
    expect(screen.getByRole("button", { name: "Diagnostics: 1 issue" })).toBeInTheDocument();

    // Once snapshot arrives without Living Ceiling, missing badge surfaces accurately
    act(() => {
      const states = createDemoInitialStates();
      delete states["light.demo_living_ceiling"];
      entityListeners.forEach((cb) => cb(states));
    });

    expect(within(main).getByRole("button", { name: /Living Ceiling/i })).toHaveAttribute(
      "data-entity-health",
      "missing",
    );
    expect(screen.getByRole("button", { name: "Diagnostics: 2 issues" })).toBeInTheDocument();
  });

  it("keeps schema warning banner and diagnostics drawer accessible when unknown schemaVersion yields zero valid floors", async () => {
    const user = userEvent.setup();
    const configLoader = createFaultyIntegrationLoader({
      schemaVersion: 99,
      dashboard: { title: "Future Config" },
      floors: [],
      entities: [],
    });
    const haClient = new FakeHaClient({}, { initialStatus: "disconnected" });

    render(<App haClient={haClient} configLoader={configLoader} locale="en" />);

    expect(
      await screen.findByText(/Unsupported configuration schema version/),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(
      screen.getByText(/No valid floor sections could be rendered/),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Inspect diagnostics" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("heading", { level: 1, name: "Dashboard Diagnostics" })).toBeInTheDocument();
    expect(within(dialog).getByText("99")).toBeInTheDocument();

    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
