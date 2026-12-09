import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { FakeHaClient, type FakeHaClientOptions } from "./adapters/fakeHaClient";
import type { ConfigLoader, HaEntityState } from "./contracts";
import { DEMO_DASHBOARD_CONFIG, createDemoInitialStates } from "./demo/demoConfig";
import { DemoConfigLoader, createDemoHaClient } from "./demo/demoConfigLoader";
import { PORTRAIT_MEDIA_QUERY } from "./hooks/useLayoutMode";
import type { DashboardConfig } from "./schema/dashboardConfig";

function installMatchMediaMock(initialPortrait: boolean) {
  let portrait = initialPortrait;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  const originalMatchMedia = window.matchMedia;

  const mql = {
    media: PORTRAIT_MEDIA_QUERY,
    get matches() {
      return portrait;
    },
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
  } as unknown as MediaQueryList;

  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: vi.fn((query: string) => {
      if (query === PORTRAIT_MEDIA_QUERY) {
        return mql;
      }
      return {
        media: query,
        matches: false,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(() => true),
      } as unknown as MediaQueryList;
    }),
  });

  return {
    setPortrait(next: boolean) {
      portrait = next;
      const evt = { matches: portrait, media: PORTRAIT_MEDIA_QUERY } as MediaQueryListEvent;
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

function createFixtureDashboard(
  options: FakeHaClientOptions & {
    configOverride?: Partial<DashboardConfig>;
    stateOverrides?: Record<string, HaEntityState>;
    deferred?: boolean;
  } = {},
) {
  const baseLoader = new DemoConfigLoader("/");
  const config: DashboardConfig = {
    ...DEMO_DASHBOARD_CONFIG,
    ...options.configOverride,
  };
  const configLoader: ConfigLoader = {
    async loadConfig() {
      return config;
    },
    resolveAssetUrl(relativePath: string) {
      return baseLoader.resolveAssetUrl(relativePath);
    },
  };
  const initialStates: Record<string, HaEntityState> = {
    ...createDemoInitialStates(),
    ...(options.stateOverrides ?? {}),
  };
  const haClient = new FakeHaClient(initialStates, {
    initialStatus: options.initialStatus ?? "disconnected",
    autoApply: options.autoApply ?? true,
  });
  if (options.deferred) {
    haClient.setDeferredServiceCalls(true);
  }
  haClient.setCameraCapabilities("camera.demo_front_porch", {
    snapshotUrl: baseLoader.resolveAssetUrl("demo/camera-porch.svg"),
    streamTypes: ["snapshot"],
  });
  return { configLoader, haClient, config };
}

describe("Batch 2A Full E2E Integration (R2: #11 + #12 + #13)", () => {
  let restoreMatchMedia: (() => void) | null = null;

  afterEach(() => {
    restoreMatchMedia?.();
    restoreMatchMedia = null;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("opens LightControlPanel via Floorplan2DViewport pin long-press, Shift+Enter, and contextmenu, throttles brightness/CCT (1..255), and rolls back on failure/timeout", async () => {
    vi.useFakeTimers();
    const { configLoader, haClient } = createFixtureDashboard({
      autoApply: false,
      deferred: true,
      stateOverrides: {
        "light.demo_living_ceiling": {
          entity_id: "light.demo_living_ceiling",
          state: "on",
          attributes: {
            friendly_name: "Living Ceiling",
            supported_color_modes: ["color_temp"],
            brightness: 215,
            color_temp_kelvin: 3000,
            min_color_temp_kelvin: 2000,
            max_color_temp_kelvin: 6500,
          },
          last_updated: "2026-12-09T10:00:00.000Z",
        },
        "light.demo_kitchen_island": {
          entity_id: "light.demo_kitchen_island",
          state: "off",
          attributes: {
            friendly_name: "Kitchen Island",
            supported_color_modes: ["onoff"],
          },
          last_updated: "2026-12-09T10:00:00.000Z",
        },
      },
    });

    render(<App haClient={haClient} configLoader={configLoader} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByText("Connected")).toBeInTheDocument();

    const main = screen.getByRole("main");
    const livingPin = within(main).getByRole("button", { name: /Living Ceiling/i });

    // 1) Long-press (450ms) opens singleton <dialog> with LightControlPanel (brightness + CCT)
    fireEvent.pointerDown(livingPin, {
      pointerId: 1,
      clientX: 100,
      clientY: 100,
      pointerType: "touch",
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(450);
    });
    fireEvent.pointerUp(window, {
      pointerId: 1,
      clientX: 100,
      clientY: 100,
      pointerType: "touch",
    });
    fireEvent.click(livingPin);
    expect(haClient.getServiceCalls()).toEqual([]);

    expect(document.querySelectorAll("dialog")).toHaveLength(1);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("heading", { level: 1, name: "Living Ceiling" })).toBeInTheDocument();

    const brightnessSlider = within(dialog).getByRole("slider", { name: /Brightness/i });
    const cctSlider = within(dialog).getByRole("slider", { name: /Color Temperature/i });
    expect(brightnessSlider).toHaveValue("215");
    expect(cctSlider).toHaveValue("3000");

    // Throttled brightness drag + trailing release commit, integer 1..255 (never brightness_pct)
    fireEvent.pointerDown(brightnessSlider);
    fireEvent.change(brightnessSlider, { target: { value: "100" } });
    expect(haClient.getServiceCalls()).toHaveLength(1);
    expect(haClient.getServiceCalls()[0]).toEqual({
      domain: "light",
      service: "turn_on",
      serviceData: { brightness: 100 },
      target: { entity_id: "light.demo_living_ceiling" },
    });
    expect(haClient.getServiceCalls()[0]?.serviceData).not.toHaveProperty("brightness_pct");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(40);
    });
    fireEvent.change(brightnessSlider, { target: { value: "160" } });
    expect(haClient.getServiceCalls()).toHaveLength(1);

    fireEvent.pointerUp(brightnessSlider);
    expect(haClient.getServiceCalls()).toHaveLength(2);
    expect(haClient.getServiceCalls()[1]).toEqual({
      domain: "light",
      service: "turn_on",
      serviceData: { brightness: 160 },
      target: { entity_id: "light.demo_living_ceiling" },
    });

    // Reject pending brightness service call -> snaps slider back to 215 and shows error toast
    await act(async () => {
      const pending = haClient.getPendingServiceCalls();
      pending[0]?.resolve();
      pending[1]?.reject(new Error("Dimmer unreachable"));
    });
    expect(brightnessSlider).toHaveValue("215");
    expect(screen.getByRole("alert")).toHaveTextContent("Dimmer unreachable");

    // Dismiss toast, drag CCT slider and verify 3s domain timeout rollback sync
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Close" }));
    fireEvent.pointerDown(cctSlider);
    fireEvent.change(cctSlider, { target: { value: "5100" } });
    fireEvent.pointerUp(cctSlider);
    expect(cctSlider).toHaveValue("5100");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(cctSlider).toHaveValue("3000");
    expect(screen.getByRole("alert")).toHaveTextContent(/did not confirm within 3s/i);

    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // 2) Shift+Enter on an onoff-only light pin opens LightControlPanel without sliders and without toggling
    haClient.clearServiceCalls();
    const kitchenPin = within(main).getByRole("button", { name: /Kitchen Island/i });
    fireEvent.keyDown(kitchenPin, { key: "Enter", shiftKey: true });
    const kitchenDialog = screen.getByRole("dialog");
    expect(within(kitchenDialog).getByRole("heading", { level: 1, name: "Kitchen Island" })).toBeInTheDocument();
    expect(within(kitchenDialog).queryByRole("slider", { name: /Brightness/i })).not.toBeInTheDocument();
    expect(within(kitchenDialog).queryByRole("slider", { name: /Color Temperature/i })).not.toBeInTheDocument();
    expect(within(kitchenDialog).getByRole("button", { name: "Turn On" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(haClient.getServiceCalls()).toEqual([]);

    fireEvent.click(within(kitchenDialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // 3) contextmenu on light pin opens LightControlPanel without toggling
    const ctxEvt = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    act(() => {
      livingPin.dispatchEvent(ctxEvt);
    });
    expect(ctxEvt.defaultPrevented).toBe(true);
    expect(within(screen.getByRole("dialog")).getByRole("slider", { name: /Brightness/i })).toBeInTheDocument();
    expect(haClient.getServiceCalls()).toEqual([]);
  });

  it("wires ClimateControlPanel in ModalHost from floorplan pin (mode, debounced temp, dual-setpoint, fan mode, 6s timeout & failure rollback)", async () => {
    vi.useFakeTimers();
    const { configLoader, haClient } = createFixtureDashboard({
      autoApply: false,
      deferred: true,
      stateOverrides: {
        "climate.demo_living_ac": {
          entity_id: "climate.demo_living_ac",
          state: "cool",
          attributes: {
            friendly_name: "Living AC",
            supported_features: 9,
            current_temperature: 23.5,
            temperature: 22,
            min_temp: 16,
            max_temp: 30,
            hvac_modes: ["off", "cool", "heat", "auto"],
            fan_mode: "auto",
            fan_modes: ["auto", "low", "high"],
          },
          last_updated: "2026-12-09T10:00:00.000Z",
        },
      },
    });

    render(<App haClient={haClient} configLoader={configLoader} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    const main = screen.getByRole("main");
    fireEvent.click(within(main).getByRole("button", { name: /Living AC/i }));

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("heading", { level: 1, name: "Living AC" })).toBeInTheDocument();

    // HVAC mode
    const heatBtn = within(dialog).getByRole("button", { name: "heat" });
    fireEvent.click(heatBtn);
    expect(heatBtn).toHaveAttribute("aria-pressed", "true");
    expect(haClient.getServiceCalls()).toContainEqual({
      domain: "climate",
      service: "set_hvac_mode",
      serviceData: { hvac_mode: "heat" },
      target: { entity_id: "climate.demo_living_ac" },
    });
    await act(async () => {
      haClient.getPendingServiceCalls()[0]?.resolve();
    });
    act(() => {
      haClient.setEntityState("climate.demo_living_ac", {
        ...haClient.getStates()["climate.demo_living_ac"],
        state: "heat",
        last_updated: "2026-12-09T10:01:00.000Z",
      });
    });

    // Fan mode
    const highFanBtn = within(dialog).getByRole("button", { name: "high" });
    fireEvent.click(highFanBtn);
    expect(highFanBtn).toHaveAttribute("aria-pressed", "true");
    expect(haClient.getServiceCalls()).toContainEqual({
      domain: "climate",
      service: "set_fan_mode",
      serviceData: { fan_mode: "high" },
      target: { entity_id: "climate.demo_living_ac" },
    });
    await act(async () => {
      haClient.getPendingServiceCalls()[0]?.resolve();
    });
    act(() => {
      haClient.setEntityState("climate.demo_living_ac", {
        ...haClient.getStates()["climate.demo_living_ac"],
        attributes: {
          ...haClient.getStates()["climate.demo_living_ac"].attributes,
          fan_mode: "high",
        },
        last_updated: "2026-12-09T10:01:05.000Z",
      });
    });

    // Debounced target temperature slider + rejection rollback
    haClient.clearServiceCalls();
    const tempSlider = within(dialog).getByRole("slider", { name: /Target Temperature/i });
    fireEvent.change(tempSlider, { target: { value: "25" } });
    expect(haClient.getServiceCalls()).toHaveLength(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(haClient.getServiceCalls()).toEqual([
      {
        domain: "climate",
        service: "set_temperature",
        serviceData: { temperature: 25 },
        target: { entity_id: "climate.demo_living_ac" },
      },
    ]);
    await act(async () => {
      haClient.getPendingServiceCalls()[0]?.reject(new Error("Thermostat offline"));
    });
    expect(tempSlider).toHaveValue("22");
    expect(screen.getByRole("alert")).toHaveTextContent("Thermostat offline");

    // 6s domain timeout rollback on Cooler (-1°C)
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Close" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Cooler (-1°C)" }));
    expect(within(dialog).getByText(/21°C/)).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5999);
    });
    expect(within(dialog).getByText(/21°C/)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(within(dialog).getByText(/22°C/)).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/did not confirm within 6s/i);

    // Dual-setpoint mode dynamically switches sliders inside ModalHost when entity supports range (bit 2)
    act(() => {
      haClient.setEntityState("climate.demo_living_ac", {
        entity_id: "climate.demo_living_ac",
        state: "heat_cool",
        attributes: {
          friendly_name: "Living AC",
          supported_features: 2,
          current_temperature: 22,
          target_temp_low: 19,
          target_temp_high: 24,
          min_temp: 16,
          max_temp: 30,
          hvac_modes: ["off", "heat_cool"],
        },
        last_updated: "2026-12-09T10:02:00.000Z",
      });
    });

    haClient.clearServiceCalls();
    const lowSlider = within(dialog).getByRole("slider", { name: /Low Target Temperature/i });
    const highSlider = within(dialog).getByRole("slider", { name: /High Target Temperature/i });
    expect(lowSlider).toHaveValue("19");
    expect(highSlider).toHaveValue("24");
    fireEvent.change(lowSlider, { target: { value: "21" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(haClient.getServiceCalls()).toEqual([
      {
        domain: "climate",
        service: "set_temperature",
        serviceData: { target_temp_low: 21, target_temp_high: 24 },
        target: { entity_id: "climate.demo_living_ac" },
      },
    ]);
  });

  it("wires CoverControlPanel in ModalHost from floorplan pin (open/stop/close, position slider, 15s domain timeout past 3s, failure rollback + toast)", async () => {
    vi.useFakeTimers();
    const { configLoader, haClient } = createFixtureDashboard({
      autoApply: false,
      deferred: true,
      stateOverrides: {
        "cover.demo_living_blinds": {
          entity_id: "cover.demo_living_blinds",
          state: "open",
          attributes: {
            friendly_name: "Living Blinds",
            current_position: 85,
            supported_features: 15,
          },
          last_updated: "2026-12-09T10:00:00.000Z",
        },
      },
    });

    render(<App haClient={haClient} configLoader={configLoader} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    const main = screen.getByRole("main");
    fireEvent.click(within(main).getByRole("button", { name: /Living Blinds/i }));

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("heading", { level: 1, name: "Living Blinds" })).toBeInTheDocument();

    const positionSlider = within(dialog).getByRole("slider", { name: /Position/i });
    expect(positionSlider).toHaveValue("85");

    // Position slider + release -> dispatches set_cover_position and rejects with rollback + toast
    fireEvent.change(positionSlider, { target: { value: "40" } });
    fireEvent.pointerUp(positionSlider);
    expect(within(dialog).getByText("40%")).toBeInTheDocument();
    expect(haClient.getServiceCalls()).toEqual([
      {
        domain: "cover",
        service: "set_cover_position",
        serviceData: { position: 40 },
        target: { entity_id: "cover.demo_living_blinds" },
      },
    ]);
    await act(async () => {
      haClient.getPendingServiceCalls()[0]?.reject(new Error("Blinds motor fault"));
    });
    expect(positionSlider).toHaveValue("85");
    expect(within(dialog).getByText("85%")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Blinds motor fault");

    // Stop command
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Close" }));
    haClient.clearServiceCalls();
    const stopBtn = within(dialog).getByRole("button", { name: "Stop" });
    fireEvent.click(stopBtn);
    expect(stopBtn).toHaveAttribute("aria-busy", "true");
    expect(haClient.getServiceCalls()).toEqual([
      {
        domain: "cover",
        service: "stop_cover",
        target: { entity_id: "cover.demo_living_blinds" },
      },
    ]);
    await act(async () => {
      haClient.getPendingServiceCalls()[0]?.resolve();
    });
    expect(stopBtn).toHaveAttribute("aria-busy", "false");

    // Open Blinds stays pending past 3s and rolls back at 15s
    const openBtn = within(dialog).getByRole("button", { name: "Open Blinds" });
    fireEvent.click(openBtn);
    expect(within(dialog).getByText("100%")).toBeInTheDocument();
    expect(openBtn).toHaveAttribute("aria-busy", "true");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3500);
    });
    expect(openBtn).toHaveAttribute("aria-busy", "true");
    expect(within(dialog).getByText("100%")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(11500);
    });
    expect(openBtn).toHaveAttribute("aria-busy", "false");
    expect(within(dialog).getByText("85%")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/did not confirm within 15s/i);
  });

  it("integrates LightSummaryControls, FloorEnvironmentSummary, and QuickControlTiles into Landscape Sidebar and PortraitBottomDrawer", async () => {
    const mm = installMatchMediaMock(false);
    restoreMatchMedia = mm.restore;

    const user = userEvent.setup();
    const configLoader = new DemoConfigLoader("/");
    const haClient = createDemoHaClient(configLoader);

    render(<App haClient={haClient} configLoader={configLoader} />);
    await screen.findByRole("heading", { level: 1, name: "HA Enhance Demo" });

    const sidebar = screen.getByRole("complementary");
    const main = screen.getByRole("main");

    // 1) Ground floor active light counts: 1/2 floor, 2/4 all
    const lightSummary = within(sidebar).getByRole("region", { name: "Lighting summary" });
    expect(within(lightSummary).getByText(/1\s*\/\s*2 on/)).toBeInTheDocument();
    expect(within(lightSummary).getByText(/2\s*\/\s*4 on/)).toBeInTheDocument();

    // Optimistically toggle Kitchen Island on -> counts update to 2/2 and 3/4
    await user.click(within(main).getByRole("button", { name: /Kitchen Island/i }));
    expect(within(lightSummary).getByText(/2\s*\/\s*2 on/)).toBeInTheDocument();
    expect(within(lightSummary).getByText(/3\s*\/\s*4 on/)).toBeInTheDocument();

    // Turn Off Floor Lights sends explicit entity_id array (never "all")
    haClient.clearServiceCalls();
    await user.click(within(lightSummary).getByRole("button", { name: "Turn Off Floor Lights" }));
    expect(haClient.getServiceCalls()).toEqual([
      {
        domain: "light",
        service: "turn_off",
        target: { entity_id: ["light.demo_living_ceiling", "light.demo_kitchen_island"] },
      },
    ]);
    expect(within(lightSummary).getByText(/0\s*\/\s*2 on/)).toBeInTheDocument();
    expect(within(lightSummary).getByText(/1\s*\/\s*4 on/)).toBeInTheDocument();

    // 2) FloorEnvironmentSummary shows Ground Floor environment + generic occupancy badges
    const groundEnv = within(sidebar).getByRole("region", { name: "Ground Floor Environment" });
    expect(within(groundEnv).getByText(/23\.2°C/)).toBeInTheDocument();
    expect(within(groundEnv).getByText(/48%/)).toBeInTheDocument();
    expect(within(groundEnv).getByText(/Partly Cloudy/i)).toBeInTheDocument();
    expect(within(groundEnv).getByText(/420 W/)).toBeInTheDocument();
    expect(within(groundEnv).getByText(/6\.4 kWh/)).toBeInTheDocument();
    const livingOccupancy = within(groundEnv).getByText("Living Occupancy").closest("[data-occupied]");
    expect(livingOccupancy).toHaveAttribute("data-occupied", "true");
    const hallwayMotion = within(groundEnv).getByText("Hallway Motion").closest("[data-occupied]");
    expect(hallwayMotion).toHaveAttribute("data-occupied", "false");

    // 3) QuickControlTiles: switch, input_boolean, script/scene, climate/cover -> ModalHost
    const groundTiles = within(sidebar).getByRole("region", { name: "Ground Floor Quick Tiles" });
    const coffeeTile = within(groundTiles).getByRole("button", { name: /Coffee Maker/i });
    const guestTile = within(groundTiles).getByRole("button", { name: /Guest Mode/i });
    expect(coffeeTile).toHaveAttribute("aria-pressed", "false");
    expect(guestTile).toHaveAttribute("aria-pressed", "false");

    await user.click(coffeeTile);
    expect(coffeeTile).toHaveAttribute("aria-pressed", "true");
    await user.click(guestTile);
    expect(guestTile).toHaveAttribute("aria-pressed", "true");

    // Trigger scene -> shows transient "Triggered"
    const movieTile = within(groundTiles).getByRole("button", { name: /Movie Night/i });
    await user.click(movieTile);
    expect(movieTile).toHaveAttribute("data-triggered", "true");
    expect(within(movieTile).getByText("Triggered")).toBeInTheDocument();

    // Quick climate tile opens ModalHost with ClimateControlPanel
    await user.click(within(groundTiles).getByRole("button", { name: "Living AC" }));
    const acDialog = screen.getByRole("dialog");
    expect(within(acDialog).getByRole("heading", { level: 1, name: "Living AC" })).toBeInTheDocument();
    expect(within(acDialog).getByRole("button", { name: "Cooler (-1°C)" })).toBeInTheDocument();
    await user.click(within(acDialog).getByRole("button", { name: "Close" }));

    // Quick cover tile opens ModalHost with CoverControlPanel
    await user.click(within(groundTiles).getByRole("button", { name: "Living Blinds" }));
    const blindsDialog = screen.getByRole("dialog");
    expect(within(blindsDialog).getByRole("heading", { level: 1, name: "Living Blinds" })).toBeInTheDocument();
    expect(within(blindsDialog).getByRole("button", { name: "Stop" })).toBeInTheDocument();
    await user.click(within(blindsDialog).getByRole("button", { name: "Close" }));

    // 4) Switch floor to Upper Floor -> updates environment, quick tiles, and Turn Off All Lights
    const floorNav = within(sidebar).getByRole("navigation", { name: "Floors" });
    await user.click(within(floorNav).getByRole("button", { name: "Upper Floor" }));

    const upperEnv = within(sidebar).getByRole("region", { name: "Upper Floor Environment" });
    expect(within(upperEnv).getByText(/21\.8°C/)).toBeInTheDocument();
    expect(within(upperEnv).getByText(/52%/)).toBeInTheDocument();
    expect(within(upperEnv).getByText(/145 W/)).toBeInTheDocument();
    expect(within(upperEnv).getByText(/2\.1 kWh/)).toBeInTheDocument();
    expect(within(upperEnv).getByText("Bedroom Presence").closest("[data-occupied]")).toHaveAttribute(
      "data-occupied",
      "false",
    );
    expect(within(lightSummary).getByText(/1\s*\/\s*2 on/)).toBeInTheDocument();

    haClient.clearServiceCalls();
    await user.click(within(lightSummary).getByRole("button", { name: "Turn Off All Lights" }));
    expect(haClient.getServiceCalls()).toEqual([
      {
        domain: "light",
        service: "turn_off",
        target: { entity_id: ["light.demo_bedroom_lamp"] },
      },
    ]);

    // 5) Switch to Portrait mode -> PortraitBottomDrawer shows synchronized summary, light counts, and quick tiles
    act(() => {
      mm.setPortrait(true);
    });
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();

    const drawer = screen.getByRole("region", { name: "Quick controls drawer" });
    await user.click(within(drawer).getByRole("button", { name: /quick controls/i }));

    const portraitEnv = within(drawer).getByRole("region", { name: "Upper Floor Environment" });
    expect(within(portraitEnv).getByText(/21\.8°C/)).toBeInTheDocument();

    const portraitLightSummary = within(drawer).getByRole("region", { name: "Lighting summary" });
    expect(within(portraitLightSummary).getByText(/0\s*\/\s*2 on/)).toBeInTheDocument();
    expect(within(portraitLightSummary).getByText(/0\s*\/\s*4 on/)).toBeInTheDocument();

    const portraitTiles = within(drawer).getByRole("region", { name: "Upper Floor Quick Tiles" });
    const fanTile = within(portraitTiles).getByRole("button", { name: /Studio Fan/i });
    expect(fanTile).toHaveAttribute("aria-pressed", "true");
    await user.click(fanTile);
    expect(fanTile).toHaveAttribute("aria-pressed", "false");
  });

  it("handles QuickControlTiles optimistic rollback and suppresses 'Triggered' on FakeHaClient rejection, and renders FloorEnvironmentSummary when summaryWidgets is empty", async () => {
    const { configLoader, haClient } = createFixtureDashboard({
      autoApply: false,
      deferred: true,
      configOverride: {
        summaryWidgets: [],
      },
    });

    const user = userEvent.setup();
    render(<App haClient={haClient} configLoader={configLoader} />);
    await screen.findByRole("heading", { level: 1, name: "HA Enhance Demo" });

    const sidebar = screen.getByRole("complementary");

    // Overview section still renders FloorEnvironmentSummary even with empty summaryWidgets
    expect(within(sidebar).getByRole("heading", { name: "Overview" })).toBeInTheDocument();
    expect(
      within(sidebar).getByRole("region", { name: "Ground Floor Environment" }),
    ).toBeInTheDocument();

    const tiles = within(sidebar).getByRole("region", { name: "Ground Floor Quick Tiles" });

    // input_boolean optimistic toggle -> reject -> rollback + toast
    const guestTile = within(tiles).getByRole("button", { name: /Guest Mode/i });
    await user.click(guestTile);
    expect(guestTile).toHaveAttribute("aria-pressed", "true");
    expect(guestTile).toHaveAttribute("aria-busy", "true");

    await act(async () => {
      haClient.getPendingServiceCalls()[0]?.reject(new Error("Guest toggle failed"));
    });
    expect(guestTile).toHaveAttribute("aria-pressed", "false");
    expect(guestTile).toHaveAttribute("aria-busy", "false");
    expect(screen.getByRole("alert")).toHaveTextContent("Guest toggle failed");

    // script & scene do NOT show "Triggered" when FakeHaClient rejects
    await user.click(within(screen.getByRole("alert")).getByRole("button", { name: "Close" }));
    const scriptTile = within(tiles).getByRole("button", { name: /Goodnight Routine/i });
    await user.click(scriptTile);
    await act(async () => {
      haClient.getPendingServiceCalls()[0]?.reject(new Error("Script failed"));
    });
    expect(scriptTile).not.toHaveAttribute("data-triggered", "true");
    expect(within(scriptTile).queryByText("Triggered")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Script failed");

    await user.click(within(screen.getByRole("alert")).getByRole("button", { name: "Close" }));
    const sceneTile = within(tiles).getByRole("button", { name: /Movie Night/i });
    await user.click(sceneTile);
    await act(async () => {
      haClient.getPendingServiceCalls()[0]?.reject(new Error("Scene failed"));
    });
    expect(sceneTile).not.toHaveAttribute("data-triggered", "true");
    expect(within(sceneTile).queryByText("Triggered")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Scene failed");
  });
});
