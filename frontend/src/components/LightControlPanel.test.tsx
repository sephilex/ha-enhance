import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeHaClient } from "../adapters/fakeHaClient";
import type { ConfigLoader, HaEntityState } from "../contracts";
import { DEMO_DASHBOARD_CONFIG, createDemoInitialStates } from "../demo/demoConfig";
import { DemoConfigLoader } from "../demo/demoConfigLoader";
import type { DashboardConfig } from "../schema/dashboardConfig";
import { DashboardProvider } from "../state/DashboardContext";
import { createDashboardStore } from "../state/createDashboardStore";
import { Floorplan2DViewport } from "./Floorplan2DViewport";
import { LightControlPanel } from "./LightControlPanel";
import { LightSummaryControls } from "./LightSummaryControls";
import { ToastHost } from "./ToastHost";

function createLightsTestSetup(options: {
  autoApply?: boolean;
  deferred?: boolean;
  configOverrides?: Partial<DashboardConfig>;
  initialStates?: Record<string, HaEntityState>;
} = {}) {
  const baseLoader = new DemoConfigLoader("/");
  const config: DashboardConfig = {
    ...DEMO_DASHBOARD_CONFIG,
    ...options.configOverrides,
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
    ...(options.initialStates ?? {}),
  };

  const haClient = new FakeHaClient(initialStates, {
    initialStatus: "disconnected",
    autoApply: options.autoApply ?? true,
  });
  if (options.deferred) {
    haClient.setDeferredServiceCalls(true);
  }

  const store = createDashboardStore(haClient, configLoader);
  return { configLoader, haClient, store, config };
}

describe("LightControlPanel (#11)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("adapts controls to supported_color_modes (hiding brightness for onoff, hiding CCT unless color_temp)", async () => {
    const { store, haClient } = createLightsTestSetup({
      configOverrides: {
        entities: [
          ...DEMO_DASHBOARD_CONFIG.entities,
          {
            id: "test-onoff-light",
            entityId: "light.test_onoff_switch",
            floorId: "ground",
            kind: "light",
            label: "Porch Sconce",
            views: { v2d: { x: 0.2, y: 0.2 } },
          },
          {
            id: "test-dimmer-light",
            entityId: "light.test_dimmer_only",
            floorId: "ground",
            kind: "light",
            label: "Hall Dimmer",
            views: { v2d: { x: 0.3, y: 0.3 } },
          },
          {
            id: "test-cct-light",
            entityId: "light.test_cct_panel",
            floorId: "ground",
            kind: "light",
            label: "Office Panel",
            views: { v2d: { x: 0.4, y: 0.4 } },
          },
        ],
      },
      initialStates: {
        "light.test_onoff_switch": {
          entity_id: "light.test_onoff_switch",
          state: "off",
          attributes: {
            friendly_name: "Porch Sconce",
            supported_color_modes: ["onoff"],
          },
        },
        "light.test_dimmer_only": {
          entity_id: "light.test_dimmer_only",
          state: "on",
          attributes: {
            friendly_name: "Hall Dimmer",
            supported_color_modes: ["brightness"],
            brightness: 128,
            color_temp_kelvin: 3200,
          },
        },
        "light.test_cct_panel": {
          entity_id: "light.test_cct_panel",
          state: "on",
          attributes: {
            friendly_name: "Office Panel",
            supported_color_modes: ["rgb", "color_temp"],
            brightness: 200,
            color_temp_kelvin: 4000,
            min_color_temp_kelvin: 2200,
            max_color_temp_kelvin: 6000,
          },
        },
      },
    });

    const cleanup = await store.getState().initialize();
    try {
      const { rerender } = render(
        <DashboardProvider store={store} haClient={haClient}>
          <LightControlPanel entityId="light.test_onoff_switch" />
        </DashboardProvider>,
      );

      expect(screen.getByRole("button", { name: "Turn On" })).toHaveAttribute(
        "aria-pressed",
        "false",
      );
      expect(screen.queryByRole("slider", { name: /Brightness/i })).not.toBeInTheDocument();
      expect(screen.queryByRole("slider", { name: /Color Temperature/i })).not.toBeInTheDocument();

      rerender(
        <DashboardProvider store={store} haClient={haClient}>
          <LightControlPanel entityId="light.test_dimmer_only" />
        </DashboardProvider>,
      );

      const dimmerSlider = screen.getByRole("slider", { name: /Brightness/i });
      expect(dimmerSlider).toHaveAttribute("min", "1");
      expect(dimmerSlider).toHaveAttribute("max", "255");
      expect(dimmerSlider).toHaveValue("128");
      expect(screen.queryByRole("slider", { name: /Color Temperature/i })).not.toBeInTheDocument();

      rerender(
        <DashboardProvider store={store} haClient={haClient}>
          <LightControlPanel entityId="light.test_cct_panel" />
        </DashboardProvider>,
      );

      expect(screen.getByRole("slider", { name: /Brightness/i })).toHaveValue("200");
      const cctSlider = screen.getByRole("slider", { name: /Color Temperature/i });
      expect(cctSlider).toHaveAttribute("min", "2200");
      expect(cctSlider).toHaveAttribute("max", "6000");
      expect(cctSlider).toHaveValue("4000");

      // Fallback when supported_color_modes is omitted (uses attribute presence)
      rerender(
        <DashboardProvider store={store} haClient={haClient}>
          <LightControlPanel entityId="light.demo_kitchen_island" />
        </DashboardProvider>,
      );
      expect(screen.getByRole("slider", { name: /Brightness/i })).toBeInTheDocument();
      expect(screen.queryByRole("slider", { name: /Color Temperature/i })).not.toBeInTheDocument();

      rerender(
        <DashboardProvider store={store} haClient={haClient}>
          <LightControlPanel entityId="light.demo_living_ceiling" />
        </DashboardProvider>,
      );
      expect(screen.getByRole("slider", { name: /Brightness/i })).toBeInTheDocument();
      expect(screen.getByRole("slider", { name: /Color Temperature/i })).toBeInTheDocument();
    } finally {
      cleanup();
    }
  });

  it("throttles brightness (1..255, never brightness_pct) and CCT slider drags with trailing commit on release, and clears timer on unmount", async () => {
    vi.useFakeTimers();
    const { store, haClient } = createLightsTestSetup({
      initialStates: {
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
        },
      },
    });

    const cleanup = await store.getState().initialize();
    try {
      const { unmount } = render(
        <DashboardProvider store={store} haClient={haClient}>
          <LightControlPanel entityId="light.demo_living_ceiling" />
        </DashboardProvider>,
      );

      const brightnessSlider = screen.getByRole("slider", { name: /Brightness/i });

      // Rapid drag steps on brightness: leading call fires immediately, intermediate updates are throttled, release commits final value
      fireEvent.pointerDown(brightnessSlider);
      fireEvent.change(brightnessSlider, { target: { value: "100" } });
      expect(brightnessSlider).toHaveValue("100");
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
      fireEvent.change(brightnessSlider, { target: { value: "140" } });
      expect(brightnessSlider).toHaveValue("140");
      expect(haClient.getServiceCalls()).toHaveLength(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(40);
      });
      fireEvent.change(brightnessSlider, { target: { value: "180" } });
      expect(brightnessSlider).toHaveValue("180");
      expect(haClient.getServiceCalls()).toHaveLength(1);

      // Releasing pointer immediately commits trailing value 180
      fireEvent.pointerUp(brightnessSlider);
      expect(haClient.getServiceCalls()).toHaveLength(2);
      expect(haClient.getServiceCalls()[1]).toEqual({
        domain: "light",
        service: "turn_on",
        serviceData: { brightness: 180 },
        target: { entity_id: "light.demo_living_ceiling" },
      });
      expect(haClient.getServiceCalls()[1]?.serviceData).not.toHaveProperty("brightness_pct");

      // CCT drag with trailing timer commit, then unmount cancels any pending timer
      haClient.clearServiceCalls();
      const cctSlider = screen.getByRole("slider", { name: /Color Temperature/i });
      fireEvent.change(cctSlider, { target: { value: "4200" } });
      expect(haClient.getServiceCalls()).toHaveLength(1);
      expect(haClient.getServiceCalls()[0]).toEqual({
        domain: "light",
        service: "turn_on",
        serviceData: { color_temp_kelvin: 4200 },
        target: { entity_id: "light.demo_living_ceiling" },
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(30);
      });
      fireEvent.change(cctSlider, { target: { value: "5000" } });
      expect(cctSlider).toHaveValue("5000");
      expect(haClient.getServiceCalls()).toHaveLength(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(150);
      });
      expect(haClient.getServiceCalls()).toHaveLength(2);
      expect(haClient.getServiceCalls()[1]).toEqual({
        domain: "light",
        service: "turn_on",
        serviceData: { color_temp_kelvin: 5000 },
        target: { entity_id: "light.demo_living_ceiling" },
      });

      // Wait for throttle cooldown, then verify queued trailing change is cancelled cleanly on unmount
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120);
      });
      haClient.clearServiceCalls();
      fireEvent.change(cctSlider, { target: { value: "5400" } });
      expect(haClient.getServiceCalls()).toHaveLength(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20);
      });
      fireEvent.change(cctSlider, { target: { value: "5800" } });
      unmount();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
      });
      expect(haClient.getServiceCalls()).toHaveLength(1);
    } finally {
      cleanup();
    }
  });

  it("shows optimistic feedback and snaps sliders back on rejection and timeout rollback", async () => {
    vi.useFakeTimers();
    const { store, haClient } = createLightsTestSetup({
      autoApply: false,
      deferred: true,
      initialStates: {
        "light.demo_living_ceiling": {
          entity_id: "light.demo_living_ceiling",
          state: "on",
          attributes: {
            friendly_name: "Living Ceiling",
            supported_color_modes: ["color_temp"],
            brightness: 215,
            color_temp_kelvin: 3000,
          },
          last_updated: "2026-12-09T10:00:00.000Z",
        },
      },
    });

    const cleanup = await store.getState().initialize();
    try {
      render(
        <DashboardProvider store={store} haClient={haClient}>
          <LightControlPanel entityId="light.demo_living_ceiling" />
          <ToastHost />
        </DashboardProvider>,
      );

      const brightnessSlider = screen.getByRole("slider", { name: /Brightness/i });
      const cctSlider = screen.getByRole("slider", { name: /Color Temperature/i });
      const powerBtn = screen.getByRole("button", { name: "Turn Off" });

      expect(brightnessSlider).toHaveValue("215");
      expect(cctSlider).toHaveValue("3000");

      // Rejection rollback on brightness
      fireEvent.pointerDown(brightnessSlider);
      fireEvent.change(brightnessSlider, { target: { value: "90" } });
      fireEvent.pointerUp(brightnessSlider);

      expect(brightnessSlider).toHaveValue("90");
      expect(powerBtn).toHaveAttribute("aria-busy", "true");

      await act(async () => {
        haClient.getPendingServiceCalls()[0]?.reject(new Error("Dimmer offline"));
      });

      expect(brightnessSlider).toHaveValue("215");
      expect(powerBtn).toHaveAttribute("aria-busy", "false");
      expect(screen.getByRole("alert")).toHaveTextContent("Dimmer offline");

      // Timeout rollback on CCT after 3000ms
      fireEvent.pointerDown(cctSlider);
      fireEvent.change(cctSlider, { target: { value: "5200" } });
      fireEvent.pointerUp(cctSlider);

      expect(cctSlider).toHaveValue("5200");
      expect(powerBtn).toHaveAttribute("aria-busy", "true");

      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });

      expect(cctSlider).toHaveValue("3000");
      expect(powerBtn).toHaveAttribute("aria-busy", "false");
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Living Ceiling did not confirm within 3s; reverted to confirmed state.",
      );
    } finally {
      cleanup();
    }
  });

  it("preserves queued trailing slider update on non-pointer/keyboard input when leading call confirms before throttle window expires", async () => {
    vi.useFakeTimers();
    const { store, haClient } = createLightsTestSetup({
      autoApply: false,
      deferred: true,
      initialStates: {
        "light.demo_living_ceiling": {
          entity_id: "light.demo_living_ceiling",
          state: "on",
          attributes: {
            friendly_name: "Living Ceiling",
            supported_color_modes: ["brightness"],
            brightness: 215,
          },
          last_updated: "2026-12-09T10:00:00.000Z",
        },
      },
    });

    const cleanup = await store.getState().initialize();
    try {
      render(
        <DashboardProvider store={store} haClient={haClient}>
          <LightControlPanel entityId="light.demo_living_ceiling" />
        </DashboardProvider>,
      );

      const brightnessSlider = screen.getByRole("slider", { name: /Brightness/i });

      // t=0: non-pointer change to 100 fires leading call
      fireEvent.change(brightnessSlider, { target: { value: "100" } });
      expect(haClient.getServiceCalls()).toEqual([
        {
          domain: "light",
          service: "turn_on",
          serviceData: { brightness: 100 },
          target: { entity_id: "light.demo_living_ceiling" },
        },
      ]);

      // t=30ms: non-pointer change to 140 queues trailing update
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30);
      });
      fireEvent.change(brightnessSlider, { target: { value: "140" } });
      expect(brightnessSlider).toHaveValue("140");
      expect(haClient.getServiceCalls()).toHaveLength(1);

      // t=50ms: leading call (100) confirms while 140 is still queued for t=120ms
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20);
      });
      await act(async () => {
        haClient.getPendingServiceCalls()[0]?.resolve();
        haClient.setEntityState("light.demo_living_ceiling", {
          entity_id: "light.demo_living_ceiling",
          state: "on",
          attributes: {
            friendly_name: "Living Ceiling",
            supported_color_modes: ["brightness"],
            brightness: 100,
          },
          last_updated: "2026-12-09T10:00:01.000Z",
        });
      });

      // Draft remains 140 while trailing timer is still pending
      expect(brightnessSlider).toHaveValue("140");

      // t=120ms: trailing update { brightness: 140 } must still dispatch
      await act(async () => {
        await vi.advanceTimersByTimeAsync(70);
      });
      expect(haClient.getServiceCalls()).toHaveLength(2);
      expect(haClient.getServiceCalls()[1]).toEqual({
        domain: "light",
        service: "turn_on",
        serviceData: { brightness: 140 },
        target: { entity_id: "light.demo_living_ceiling" },
      });
    } finally {
      cleanup();
    }
  });
});

describe("Floorplan2DViewport light pin secondary triggers (#11)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("opens entity control on 450ms long-press without toggling, and preserves single-tap toggle", async () => {
    vi.useFakeTimers();
    const { store, haClient } = createLightsTestSetup();
    const cleanup = await store.getState().initialize();

    try {
      render(
        <DashboardProvider store={store} haClient={haClient}>
          <Floorplan2DViewport activeFloorId="ground" onSelectFloor={vi.fn()} />
        </DashboardProvider>,
      );

      const livingPin = screen.getByRole("button", { name: /Living Ceiling/i });

      // Long-press (450ms) opens modal without firing light.toggle on trailing click
      fireEvent.pointerDown(livingPin, {
        pointerId: 1,
        clientX: 120,
        clientY: 120,
        pointerType: "touch",
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(449);
      });
      expect(store.getState().activeModal).toBeNull();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(store.getState().activeModal).toEqual({
        entityId: "light.demo_living_ceiling",
        mode: "control",
      });

      fireEvent.pointerUp(window, {
        pointerId: 1,
        clientX: 120,
        clientY: 120,
        pointerType: "touch",
      });
      fireEvent.click(livingPin);
      expect(haClient.getServiceCalls()).toEqual([]);

      // Fresh single tap still toggles immediately
      store.getState().closeEntityControl();
      fireEvent.pointerDown(livingPin, {
        pointerId: 2,
        clientX: 120,
        clientY: 120,
        pointerType: "touch",
      });
      fireEvent.pointerUp(window, {
        pointerId: 2,
        clientX: 120,
        clientY: 120,
        pointerType: "touch",
      });
      fireEvent.click(livingPin);

      expect(store.getState().activeModal).toBeNull();
      expect(haClient.getServiceCalls()).toEqual([
        {
          domain: "light",
          service: "toggle",
          target: { entity_id: "light.demo_living_ceiling" },
        },
      ]);
    } finally {
      cleanup();
    }
  });

  it("opens entity control on contextmenu and Shift+Enter / ContextMenu keys without toggling", async () => {
    const { store, haClient } = createLightsTestSetup();
    const cleanup = await store.getState().initialize();

    try {
      render(
        <DashboardProvider store={store} haClient={haClient}>
          <Floorplan2DViewport activeFloorId="ground" onSelectFloor={vi.fn()} />
        </DashboardProvider>,
      );

      const livingPin = screen.getByRole("button", { name: /Living Ceiling/i });

      // Right-click / contextmenu
      const contextEvent = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
      livingPin.dispatchEvent(contextEvent);
      expect(contextEvent.defaultPrevented).toBe(true);
      expect(store.getState().activeModal).toEqual({
        entityId: "light.demo_living_ceiling",
        mode: "control",
      });
      expect(haClient.getServiceCalls()).toEqual([]);

      // Shift+Enter
      store.getState().closeEntityControl();
      fireEvent.keyDown(livingPin, { key: "Enter", shiftKey: true });
      expect(store.getState().activeModal).toEqual({
        entityId: "light.demo_living_ceiling",
        mode: "control",
      });
      expect(haClient.getServiceCalls()).toEqual([]);

      // ContextMenu key
      store.getState().closeEntityControl();
      fireEvent.keyDown(livingPin, { key: "ContextMenu" });
      expect(store.getState().activeModal).toEqual({
        entityId: "light.demo_living_ceiling",
        mode: "control",
      });
      expect(haClient.getServiceCalls()).toEqual([]);
    } finally {
      cleanup();
    }
  });

  it("cancels long-press on drag > 8px, multi-touch pinch, pointerUp, pointerCancel, and unmount", async () => {
    vi.useFakeTimers();
    const { store, haClient } = createLightsTestSetup();
    const cleanup = await store.getState().initialize();

    try {
      const { unmount } = render(
        <DashboardProvider store={store} haClient={haClient}>
          <Floorplan2DViewport activeFloorId="ground" onSelectFloor={vi.fn()} />
        </DashboardProvider>,
      );

      const livingPin = screen.getByRole("button", { name: /Living Ceiling/i });

      // 1. Drag > 8px cancels long-press
      fireEvent.pointerDown(livingPin, {
        pointerId: 1,
        clientX: 100,
        clientY: 100,
        pointerType: "touch",
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
      });
      fireEvent.pointerMove(window, {
        pointerId: 1,
        clientX: 112,
        clientY: 100,
        pointerType: "touch",
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(store.getState().activeModal).toBeNull();
      fireEvent.pointerUp(window, {
        pointerId: 1,
        clientX: 112,
        clientY: 100,
        pointerType: "touch",
      });

      // 2. Multi-touch pinch cancels long-press
      fireEvent.pointerDown(livingPin, {
        pointerId: 2,
        clientX: 100,
        clientY: 100,
        pointerType: "touch",
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
      });
      fireEvent.pointerDown(screen.getByTestId("floorplan-stage"), {
        pointerId: 3,
        clientX: 200,
        clientY: 100,
        pointerType: "touch",
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(store.getState().activeModal).toBeNull();
      fireEvent.pointerUp(window, { pointerId: 2, clientX: 100, clientY: 100, pointerType: "touch" });
      fireEvent.pointerUp(window, { pointerId: 3, clientX: 200, clientY: 100, pointerType: "touch" });

      // 3. pointerCancel cancels long-press
      fireEvent.pointerDown(livingPin, {
        pointerId: 4,
        clientX: 100,
        clientY: 100,
        pointerType: "touch",
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
      });
      fireEvent.pointerCancel(window, {
        pointerId: 4,
        clientX: 100,
        clientY: 100,
        pointerType: "touch",
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(store.getState().activeModal).toBeNull();

      // 4. Unmount cancels long-press
      fireEvent.pointerDown(livingPin, {
        pointerId: 5,
        clientX: 100,
        clientY: 100,
        pointerType: "touch",
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
      });
      unmount();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(store.getState().activeModal).toBeNull();
      expect(haClient.getServiceCalls()).toEqual([]);
    } finally {
      cleanup();
    }
  });
});

describe("LightSummaryControls & turnOffLights (#11)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("tracks per-floor and whole-home active light counts (live + optimistic), and sends scoped batch turn_off without entity_id='all'", async () => {
    const user = userEvent.setup();
    const { store, haClient } = createLightsTestSetup();
    const cleanup = await store.getState().initialize();

    try {
      render(
        <DashboardProvider store={store} haClient={haClient}>
          <LightSummaryControls />
        </DashboardProvider>,
      );

      // Demo initial states:
      // ground: living_ceiling (on), kitchen_island (off) -> 1 / 2 on
      // upper: studio_desk (off), bedroom_lamp (on) -> 1 / 2 on
      // total: 2 / 4 on
      expect(screen.getByText(/1\s*\/\s*2/)).toBeInTheDocument();
      expect(screen.getByText(/2\s*\/\s*4/)).toBeInTheDocument();

      // Optimistically turn on kitchen island -> counts update immediately to 2/2 and 3/4
      await act(async () => {
        await store.getState().toggleLight("light.demo_kitchen_island");
      });
      expect(screen.getByText(/2\s*\/\s*2/)).toBeInTheDocument();
      expect(screen.getByText(/3\s*\/\s*4/)).toBeInTheDocument();

      // Turn Off Floor Lights sends strictly active configured ground lights
      haClient.clearServiceCalls();
      const turnOffFloorBtn = screen.getByRole("button", { name: /Turn Off Floor Lights/i });
      expect(turnOffFloorBtn).toBeEnabled();
      await user.click(turnOffFloorBtn);

      expect(haClient.getServiceCalls()).toEqual([
        {
          domain: "light",
          service: "turn_off",
          target: {
            entity_id: ["light.demo_living_ceiling", "light.demo_kitchen_island"],
          },
        },
      ]);
      expect(turnOffFloorBtn).toBeDisabled();
      expect(screen.getByText(/0\s*\/\s*2/)).toBeInTheDocument();
      expect(screen.getByText(/1\s*\/\s*4/)).toBeInTheDocument();

      // Switch to Upper Floor -> floor count reflects upper lights (1/2) and re-enables Turn Off Floor Lights
      act(() => {
        store.getState().setActiveFloor("upper");
      });
      expect(screen.getByText(/1\s*\/\s*2/)).toBeInTheDocument();
      expect(turnOffFloorBtn).toBeEnabled();

      // Turn Off All Lights sends strictly remaining active configured lights
      haClient.clearServiceCalls();
      const turnOffAllBtn = screen.getByRole("button", { name: /Turn Off All Lights/i });
      expect(turnOffAllBtn).toBeEnabled();
      await user.click(turnOffAllBtn);

      expect(haClient.getServiceCalls()).toEqual([
        {
          domain: "light",
          service: "turn_off",
          target: {
            entity_id: ["light.demo_bedroom_lamp"],
          },
        },
      ]);
      expect(turnOffFloorBtn).toBeDisabled();
      expect(turnOffAllBtn).toBeDisabled();

      // turnOffLights([]) is a no-op
      haClient.clearServiceCalls();
      await act(async () => {
        await store.getState().turnOffLights([]);
      });
      expect(haClient.getServiceCalls()).toEqual([]);
    } finally {
      cleanup();
    }
  });

  it("enforces token-guarded per-entity rollback on batch turn_off failure/timeout and returns boolean from callEntityService", async () => {
    vi.useFakeTimers();
    const { store, haClient } = createLightsTestSetup({
      autoApply: false,
      deferred: true,
      initialStates: {
        "light.demo_living_ceiling": {
          entity_id: "light.demo_living_ceiling",
          state: "on",
          attributes: { friendly_name: "Living Ceiling", brightness: 215 },
          last_updated: "2026-12-09T10:00:00.000Z",
        },
        "light.demo_kitchen_island": {
          entity_id: "light.demo_kitchen_island",
          state: "on",
          attributes: { friendly_name: "Kitchen Island", brightness: 180 },
          last_updated: "2026-12-09T10:00:00.000Z",
        },
      },
    });
    const cleanup = await store.getState().initialize();

    try {
      render(
        <DashboardProvider store={store} haClient={haClient}>
          <LightSummaryControls />
          <ToastHost />
        </DashboardProvider>,
      );

      // Start batch turn off for both ground lights
      let batchPromise: Promise<void>;
      act(() => {
        batchPromise = store
          .getState()
          .turnOffLights(["light.demo_living_ceiling", "light.demo_kitchen_island"]);
      });

      expect(store.getState().entities["light.demo_living_ceiling"]?.state).toBe("off");
      expect(store.getState().entities["light.demo_kitchen_island"]?.state).toBe("off");
      expect(store.getState().pendingEntityIds["light.demo_living_ceiling"]).toBe(true);
      expect(store.getState().pendingEntityIds["light.demo_kitchen_island"]).toBe(true);

      // User immediately overrides living_ceiling back ON with a newer token while batch is in flight
      let overrideCallPromise!: Promise<boolean>;
      act(() => {
        overrideCallPromise = store.getState().callEntityService("light.demo_living_ceiling", {
          domain: "light",
          service: "turn_on",
          target: { entity_id: "light.demo_living_ceiling" },
        });
      });

      // Batch rejects: kitchen_island rolls back to "on" with toast, while living_ceiling keeps newer "on" token intact!
      await act(async () => {
        haClient.getPendingServiceCalls()[0]?.reject(new Error("Batch failed"));
        await batchPromise!;
      });

      expect(store.getState().entities["light.demo_kitchen_island"]?.state).toBe("on");
      expect(store.getState().pendingEntityIds["light.demo_kitchen_island"]).toBeUndefined();
      expect(store.getState().entities["light.demo_living_ceiling"]?.state).toBe("on");
      expect(store.getState().pendingEntityIds["light.demo_living_ceiling"]).toBe(true);

      const alerts = screen.getAllByRole("alert");
      expect(alerts).toHaveLength(1);
      expect(alerts[0]).toHaveTextContent(/Kitchen Island.*Batch failed/);

      // Resolve the newer per-entity call -> callEntityService returns true
      let resolvedResult = false;
      await act(async () => {
        haClient.getPendingServiceCalls()[0]?.resolve();
        resolvedResult = await overrideCallPromise;
      });
      expect(resolvedResult).toBe(true);

      // Verify callEntityService returns false on rejection
      let rejectedResult = true;
      await act(async () => {
        const p = store.getState().callEntityService("light.demo_kitchen_island", {
          domain: "light",
          service: "turn_off",
          target: { entity_id: "light.demo_kitchen_island" },
        });
        haClient.getPendingServiceCalls()[0]?.reject(new Error("Rejected"));
        rejectedResult = await p;
      });
      expect(rejectedResult).toBe(false);

      // Verify independent timeout rollback for remaining unconfirmed entity in a batch
      act(() => {
        void store
          .getState()
          .turnOffLights(["light.demo_kitchen_island", "light.demo_bedroom_lamp"]);
      });
      act(() => {
        haClient.setEntityState("light.demo_kitchen_island", {
          entity_id: "light.demo_kitchen_island",
          state: "off",
          attributes: { friendly_name: "Kitchen Island", brightness: 0 },
          last_updated: "2026-12-09T10:01:00.000Z",
        });
      });
      expect(store.getState().pendingEntityIds["light.demo_kitchen_island"]).toBeUndefined();
      expect(store.getState().pendingEntityIds["light.demo_bedroom_lamp"]).toBe(true);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(store.getState().entities["light.demo_bedroom_lamp"]?.state).toBe("on");
      expect(store.getState().pendingEntityIds["light.demo_bedroom_lamp"]).toBeUndefined();
      expect(within(screen.getByRole("region", { name: "Notifications" })).getAllByRole("alert").some(
        (el) => el.textContent?.includes("Bedroom Lamp"),
      )).toBe(true);
    } finally {
      cleanup();
    }
  });
});
