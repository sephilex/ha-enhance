import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeHaClient, type FakeHaClientOptions } from "../adapters/fakeHaClient";
import type { ConfigLoader, HaEntityState } from "../contracts";
import { DEMO_DASHBOARD_CONFIG, createDemoInitialStates } from "../demo/demoConfig";
import { DemoConfigLoader } from "../demo/demoConfigLoader";
import type { DashboardConfig } from "../schema/dashboardConfig";
import { DashboardProvider, useDashboardStore } from "../state/DashboardContext";
import { createDashboardStore } from "../state/createDashboardStore";
import { resolveEntityKind } from "../state/entityHelpers";
import { ClimateControlPanel } from "./ClimateControlPanel";
import { CoverControlPanel } from "./CoverControlPanel";
import { Floorplan2DViewport } from "./Floorplan2DViewport";
import { ToastHost } from "./ToastHost";
import { computeOptimisticPatch } from "../state/optimisticEngine";

function createTestSetup(
  options: FakeHaClientOptions & {
    stateOverrides?: Record<string, HaEntityState>;
  } = {},
) {
  const baseLoader = new DemoConfigLoader("/");
  const config: DashboardConfig = DEMO_DASHBOARD_CONFIG;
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

  const store = createDashboardStore(haClient, configLoader);
  return { configLoader, haClient, store };
}

function TestViewportBridge() {
  const activeFloorId = useDashboardStore((s) => s.activeFloorId);
  const setActiveFloor = useDashboardStore((s) => s.setActiveFloor);
  return <Floorplan2DViewport activeFloorId={activeFloorId} onSelectFloor={setActiveFloor} />;
}

function TestModalBridge() {
  const config = useDashboardStore((s) => s.config);
  const activeModal = useDashboardStore((s) => s.activeModal);
  const closeEntityControl = useDashboardStore((s) => s.closeEntityControl);

  if (!activeModal) {
    return null;
  }

  const binding = config?.entities.find((item) => item.entityId === activeModal.entityId);
  const kind = resolveEntityKind(activeModal.entityId, binding);

  return (
    <dialog open aria-label={binding?.label ?? activeModal.entityId}>
      <h1>{binding?.label ?? activeModal.entityId}</h1>
      <button type="button" onClick={closeEntityControl}>
        Close
      </button>
      {kind === "climate" && <ClimateControlPanel entityId={activeModal.entityId} />}
      {kind === "cover" && <CoverControlPanel entityId={activeModal.entityId} />}
    </dialog>
  );
}

describe("ClimateControlPanel & CoverControlPanel (#12)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("ClimateControlPanel", () => {
    it("switches HVAC modes, supports Cooler/Warmer steppers, and debounces single-setpoint temperature slider", async () => {
      vi.useFakeTimers();
      const { haClient, store } = createTestSetup({ autoApply: false });
      haClient.setDeferredServiceCalls(true);
      const dispose = await store.getState().initialize();

      try {
        render(
          <DashboardProvider store={store} haClient={haClient}>
            <ClimateControlPanel entityId="climate.demo_living_ac" />
            <ToastHost />
          </DashboardProvider>,
        );

        expect(screen.getByText(/23\.5°C/)).toBeInTheDocument();
        expect(screen.getByText(/22°C/)).toBeInTheDocument();

        // HVAC mode switch
        const heatBtn = screen.getByRole("button", { name: "heat" });
        expect(heatBtn).toHaveAttribute("aria-pressed", "false");
        fireEvent.click(heatBtn);
        expect(heatBtn).toHaveAttribute("aria-pressed", "true");
        expect(heatBtn).toHaveAttribute("aria-busy", "true");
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
            last_updated: "2026-12-09T12:01:00.000Z",
          });
        });
        expect(heatBtn).toHaveAttribute("aria-busy", "false");

        // Immediate Cooler (-1°C) and Warmer (+1°C) steppers
        haClient.clearServiceCalls();
        const coolerBtn = screen.getByRole("button", { name: "Cooler (-1°C)" });
        fireEvent.click(coolerBtn);
        expect(screen.getByText(/21°C/)).toBeInTheDocument();
        expect(coolerBtn).toHaveAttribute("aria-busy", "true");
        expect(haClient.getServiceCalls()).toEqual([
          {
            domain: "climate",
            service: "set_temperature",
            serviceData: { temperature: 21 },
            target: { entity_id: "climate.demo_living_ac" },
          },
        ]);

        act(() => {
          haClient.getPendingServiceCalls()[0]?.resolve();
          haClient.setEntityState("climate.demo_living_ac", {
            ...haClient.getStates()["climate.demo_living_ac"],
            attributes: {
              ...haClient.getStates()["climate.demo_living_ac"].attributes,
              temperature: 21,
            },
            last_updated: "2026-12-09T12:01:05.000Z",
          });
        });

        const warmerBtn = screen.getByRole("button", { name: "Warmer (+1°C)" });
        fireEvent.click(warmerBtn);
        expect(screen.getByText(/22°C/)).toBeInTheDocument();
        expect(haClient.getServiceCalls()).toHaveLength(2);
        expect(haClient.getServiceCalls()[1]).toEqual({
          domain: "climate",
          service: "set_temperature",
          serviceData: { temperature: 22 },
          target: { entity_id: "climate.demo_living_ac" },
        });

        act(() => {
          haClient.getPendingServiceCalls()[0]?.resolve();
          haClient.setEntityState("climate.demo_living_ac", {
            ...haClient.getStates()["climate.demo_living_ac"],
            attributes: {
              ...haClient.getStates()["climate.demo_living_ac"].attributes,
              temperature: 22,
            },
            last_updated: "2026-12-09T12:01:10.000Z",
          });
        });

        // Debounced temperature slider (~250ms)
        haClient.clearServiceCalls();
        const slider = screen.getByRole("slider", { name: /target temperature/i });
        fireEvent.change(slider, { target: { value: "24" } });
        fireEvent.change(slider, { target: { value: "25" } });
        fireEvent.change(slider, { target: { value: "26" } });

        // Immediate draft display without dispatching yet
        expect(screen.getByText(/26°C/)).toBeInTheDocument();
        expect(haClient.getServiceCalls()).toHaveLength(0);

        await act(async () => {
          await vi.advanceTimersByTimeAsync(249);
        });
        expect(haClient.getServiceCalls()).toHaveLength(0);

        await act(async () => {
          await vi.advanceTimersByTimeAsync(1);
        });
        expect(haClient.getServiceCalls()).toEqual([
          {
            domain: "climate",
            service: "set_temperature",
            serviceData: { temperature: 26 },
            target: { entity_id: "climate.demo_living_ac" },
          },
        ]);
      } finally {
        dispose();
      }
    });

    it("renders dual-setpoint controls when supported_features & 2 or target_temp_low/high are present and clamps low <= high", async () => {
      vi.useFakeTimers();
      const { haClient, store } = createTestSetup({
        stateOverrides: {
          "climate.demo_living_ac": {
            entity_id: "climate.demo_living_ac",
            state: "heat_cool",
            attributes: {
              friendly_name: "Living AC",
              supported_features: 2,
              current_temperature: 22,
              target_temp_low: 20,
              target_temp_high: 24,
              min_temp: 16,
              max_temp: 30,
              hvac_modes: ["off", "heat_cool", "cool", "heat"],
            },
          },
        },
      });
      const dispose = await store.getState().initialize();

      try {
        render(
          <DashboardProvider store={store} haClient={haClient}>
            <ClimateControlPanel entityId="climate.demo_living_ac" />
          </DashboardProvider>,
        );

        expect(screen.queryByRole("button", { name: "Cooler (-1°C)" })).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Warmer (+1°C)" })).not.toBeInTheDocument();

        const lowSlider = screen.getByRole("slider", { name: /low/i });
        const highSlider = screen.getByRole("slider", { name: /high/i });
        expect(lowSlider).toHaveValue("20");
        expect(highSlider).toHaveValue("24");

        // Dragging low above high (26 > 24) clamps low <= high
        fireEvent.change(lowSlider, { target: { value: "26" } });
        expect(Number((lowSlider as HTMLInputElement).value)).toBeLessThanOrEqual(
          Number((highSlider as HTMLInputElement).value),
        );

        await act(async () => {
          await vi.advanceTimersByTimeAsync(250);
        });

        const calls = haClient.getServiceCalls();
        expect(calls).toHaveLength(1);
        expect(calls[0]).toEqual({
          domain: "climate",
          service: "set_temperature",
          serviceData: {
            target_temp_low: 24,
            target_temp_high: 24,
          },
          target: { entity_id: "climate.demo_living_ac" },
        });

        // Also clamps high >= low when high is moved below low
        haClient.clearServiceCalls();
        fireEvent.change(lowSlider, { target: { value: "21" } });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(250);
        });
        haClient.clearServiceCalls();

        fireEvent.change(highSlider, { target: { value: "18" } });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(250);
        });
        expect(haClient.getServiceCalls()[0]?.serviceData).toEqual({
          target_temp_low: 21,
          target_temp_high: 21,
        });
      } finally {
        dispose();
      }
    });

    it("detects dual-setpoint mode when target_temp_low/high exist without supported_features and verifies optimistic/FakeHaClient updates", async () => {
      vi.useFakeTimers();
      const { haClient, store } = createTestSetup({
        stateOverrides: {
          "climate.demo_living_ac": {
            entity_id: "climate.demo_living_ac",
            state: "heat_cool",
            attributes: {
              friendly_name: "Living AC",
              target_temp_low: 19,
              target_temp_high: 25,
              hvac_modes: ["off", "heat_cool"],
            },
          },
        },
      });
      const dispose = await store.getState().initialize();

      try {
        render(
          <DashboardProvider store={store} haClient={haClient}>
            <ClimateControlPanel entityId="climate.demo_living_ac" />
          </DashboardProvider>,
        );

        const lowSlider = screen.getByRole("slider", { name: /low/i });
        const highSlider = screen.getByRole("slider", { name: /high/i });
        fireEvent.change(lowSlider, { target: { value: "21" } });

        await act(async () => {
          await vi.advanceTimersByTimeAsync(250);
        });

        expect(haClient.getStates()["climate.demo_living_ac"]?.attributes).toMatchObject({
          target_temp_low: 21,
          target_temp_high: 25,
        });
        expect(lowSlider).toHaveValue("21");
        expect(highSlider).toHaveValue("25");
      } finally {
        dispose();
      }
    });

    it("prefers attribute-first single setpoint when supported_features has both bit 1 and bit 2 in cool mode and switches to dual setpoint in heat_cool mode", async () => {
      vi.useFakeTimers();
      const { haClient, store } = createTestSetup({
        stateOverrides: {
          "climate.demo_living_ac": {
            entity_id: "climate.demo_living_ac",
            state: "cool",
            attributes: {
              friendly_name: "Living AC",
              supported_features: 3, // TARGET_TEMPERATURE (1) | TARGET_TEMPERATURE_RANGE (2)
              current_temperature: 25,
              temperature: 24,
              target_temp_low: null,
              target_temp_high: null,
              min_temp: 16,
              max_temp: 30,
              hvac_modes: ["off", "cool", "heat", "heat_cool"],
            },
          },
        },
      });
      const dispose = await store.getState().initialize();

      try {
        render(
          <DashboardProvider store={store} haClient={haClient}>
            <ClimateControlPanel entityId="climate.demo_living_ac" />
          </DashboardProvider>,
        );

        // Single setpoint controls are rendered despite bit 2 being present in supported_features
        expect(screen.getByRole("button", { name: "Cooler (-1°C)" })).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Warmer (+1°C)" })).toBeInTheDocument();
        const singleSlider = screen.getByRole("slider", { name: /Target Temperature/i });
        expect(singleSlider).toHaveValue("24");
        expect(screen.queryByRole("slider", { name: /Low Target Temperature/i })).not.toBeInTheDocument();

        fireEvent.change(singleSlider, { target: { value: "21" } });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(250);
        });
        expect(haClient.getServiceCalls()).toEqual([
          {
            domain: "climate",
            service: "set_temperature",
            serviceData: { temperature: 21 },
            target: { entity_id: "climate.demo_living_ac" },
          },
        ]);

        // Switching entity to heat_cool with target_temp_low/high and temperature: null switches to dual-setpoint
        act(() => {
          haClient.setEntityState("climate.demo_living_ac", {
            entity_id: "climate.demo_living_ac",
            state: "heat_cool",
            attributes: {
              friendly_name: "Living AC",
              supported_features: 3,
              current_temperature: 22,
              temperature: null,
              target_temp_low: 19,
              target_temp_high: 25,
              min_temp: 16,
              max_temp: 30,
              hvac_modes: ["off", "cool", "heat", "heat_cool"],
            },
            last_updated: new Date(Date.now() + 1000).toISOString(),
          });
        });

        expect(screen.queryByRole("button", { name: "Cooler (-1°C)" })).not.toBeInTheDocument();
        expect(screen.getByRole("slider", { name: /Low Target Temperature/i })).toHaveValue("19");
        expect(screen.getByRole("slider", { name: /High Target Temperature/i })).toHaveValue("25");
      } finally {
        dispose();
      }
    });

    it("gates fan mode controls strictly on capability and non-empty fan_modes", async () => {
      // Case 1: supported_features & 8 WITHOUT fan_modes -> hidden
      const setupNoModes = createTestSetup({
        stateOverrides: {
          "climate.demo_living_ac": {
            entity_id: "climate.demo_living_ac",
            state: "cool",
            attributes: {
              supported_features: 9,
              temperature: 22,
              fan_modes: [],
              hvac_modes: ["off", "cool"],
            },
          },
        },
      });
      const dispose1 = await setupNoModes.store.getState().initialize();
      const view1 = render(
        <DashboardProvider store={setupNoModes.store} haClient={setupNoModes.haClient}>
          <ClimateControlPanel entityId="climate.demo_living_ac" />
        </DashboardProvider>,
      );
      expect(screen.queryByRole("group", { name: /fan mode/i })).not.toBeInTheDocument();
      view1.unmount();
      dispose1();

      // Case 2: fan_modes present WITHOUT bit 8 in supported_features -> hidden
      const setupNoFlag = createTestSetup({
        stateOverrides: {
          "climate.demo_living_ac": {
            entity_id: "climate.demo_living_ac",
            state: "cool",
            attributes: {
              supported_features: 1,
              temperature: 22,
              fan_mode: "auto",
              fan_modes: ["auto", "low", "high"],
              hvac_modes: ["off", "cool"],
            },
          },
        },
      });
      const dispose2 = await setupNoFlag.store.getState().initialize();
      const view2 = render(
        <DashboardProvider store={setupNoFlag.store} haClient={setupNoFlag.haClient}>
          <ClimateControlPanel entityId="climate.demo_living_ac" />
        </DashboardProvider>,
      );
      expect(screen.queryByRole("button", { name: "high" })).not.toBeInTheDocument();
      view2.unmount();
      dispose2();

      // Case 3: supported_features & 8 AND non-empty fan_modes -> shown and dispatches set_fan_mode
      const setupWithFan = createTestSetup({
        stateOverrides: {
          "climate.demo_living_ac": {
            entity_id: "climate.demo_living_ac",
            state: "cool",
            attributes: {
              supported_features: 9,
              temperature: 22,
              fan_mode: "auto",
              fan_modes: ["auto", "low", "high"],
              hvac_modes: ["off", "cool"],
            },
          },
        },
      });
      const dispose3 = await setupWithFan.store.getState().initialize();
      const view3 = render(
        <DashboardProvider store={setupWithFan.store} haClient={setupWithFan.haClient}>
          <ClimateControlPanel entityId="climate.demo_living_ac" />
        </DashboardProvider>,
      );

      const highFanBtn = screen.getByRole("button", { name: "high" });
      expect(highFanBtn).toHaveAttribute("aria-pressed", "false");
      fireEvent.click(highFanBtn);
      expect(highFanBtn).toHaveAttribute("aria-pressed", "true");
      expect(setupWithFan.haClient.getServiceCalls()).toContainEqual({
        domain: "climate",
        service: "set_fan_mode",
        serviceData: { fan_mode: "high" },
        target: { entity_id: "climate.demo_living_ac" },
      });
      view3.unmount();
      dispose3();

      // Case 4: supported_features omitted AND non-empty fan_modes -> shown
      const setupOmittedFeatures = createTestSetup({
        stateOverrides: {
          "climate.demo_living_ac": {
            entity_id: "climate.demo_living_ac",
            state: "cool",
            attributes: {
              temperature: 22,
              fan_mode: "low",
              fan_modes: ["low", "high"],
              hvac_modes: ["off", "cool"],
            },
          },
        },
      });
      const dispose4 = await setupOmittedFeatures.store.getState().initialize();
      try {
        render(
          <DashboardProvider store={setupOmittedFeatures.store} haClient={setupOmittedFeatures.haClient}>
            <ClimateControlPanel entityId="climate.demo_living_ac" />
          </DashboardProvider>,
        );
        expect(screen.getByRole("group", { name: /fan mode/i })).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "low" })).toHaveAttribute("aria-pressed", "true");
      } finally {
        dispose4();
      }
    });

    it("cancels pending debounce timer on immediate button click and unmount, and rolls back on failure or 6s timeout", async () => {
      vi.useFakeTimers();
      const { haClient, store } = createTestSetup({ autoApply: false });
      haClient.setDeferredServiceCalls(true);
      const dispose = await store.getState().initialize();

      try {
        const view = render(
          <DashboardProvider store={store} haClient={haClient}>
            <ClimateControlPanel entityId="climate.demo_living_ac" />
            <ToastHost />
          </DashboardProvider>,
        );

        // Start slider debounce then immediately click Cooler (-1°C)
        const slider = screen.getByRole("slider", { name: /target temperature/i });
        fireEvent.change(slider, { target: { value: "27" } });
        fireEvent.click(screen.getByRole("button", { name: "Cooler (-1°C)" }));

        await act(async () => {
          await vi.advanceTimersByTimeAsync(300);
        });

        // Only the immediate Cooler (-1°C) call was dispatched; 27 was cancelled
        expect(haClient.getServiceCalls()).toEqual([
          {
            domain: "climate",
            service: "set_temperature",
            serviceData: { temperature: 21 },
            target: { entity_id: "climate.demo_living_ac" },
          },
        ]);

        // Reject pending call -> rolls back to 22°C and displays error toast
        await act(async () => {
          haClient.getPendingServiceCalls()[0]?.reject(new Error("Thermostat offline"));
        });
        expect(screen.getByText(/22°C/)).toBeInTheDocument();
        expect(screen.getByRole("alert")).toHaveTextContent("Thermostat offline");

        // Debounced slider change rejection snaps slider value back to 22
        fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Close" }));
        haClient.clearServiceCalls();
        fireEvent.change(slider, { target: { value: "26" } });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(250);
        });
        expect(slider).toHaveValue("26");
        await act(async () => {
          haClient.getPendingServiceCalls()[0]?.reject(new Error("Setpoint rejected"));
        });
        expect(slider).toHaveValue("22");
        expect(screen.getByRole("alert")).toHaveTextContent("Setpoint rejected");

        // Trigger Cooler (-1°C) and test 6s climate timeout
        fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Close" }));
        haClient.clearServiceCalls();
        fireEvent.click(screen.getByRole("button", { name: "Cooler (-1°C)" }));
        expect(screen.getByText(/21°C/)).toBeInTheDocument();

        await act(async () => {
          await vi.advanceTimersByTimeAsync(5999);
        });
        expect(screen.getByText(/21°C/)).toBeInTheDocument();
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();

        await act(async () => {
          await vi.advanceTimersByTimeAsync(1);
        });
        expect(screen.getByText(/22°C/)).toBeInTheDocument();
        expect(screen.getByRole("alert")).toHaveTextContent(
          "Living AC did not confirm within 6s; reverted to confirmed state.",
        );

        // Unmount cancels pending debounce timer
        haClient.clearServiceCalls();
        fireEvent.change(screen.getByRole("slider", { name: /target temperature/i }), {
          target: { value: "28" },
        });
        view.unmount();

        await act(async () => {
          await vi.advanceTimersByTimeAsync(300);
        });
        expect(haClient.getServiceCalls()).toHaveLength(0);
      } finally {
        dispose();
      }
    });
  });

  describe("CoverControlPanel", () => {
    it("hides position slider when supported_features & 4 is not set", async () => {
      const { haClient, store } = createTestSetup({
        stateOverrides: {
          "cover.demo_living_blinds": {
            entity_id: "cover.demo_living_blinds",
            state: "open",
            attributes: {
              friendly_name: "Living Blinds",
              current_position: 85,
              supported_features: 3, // OPEN | CLOSE only, no SET_POSITION (4)
            },
          },
        },
      });
      const dispose = await store.getState().initialize();

      try {
        render(
          <DashboardProvider store={store} haClient={haClient}>
            <CoverControlPanel entityId="cover.demo_living_blinds" />
          </DashboardProvider>,
        );

        expect(screen.getByRole("button", { name: "Open Blinds" })).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Stop" })).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Close Blinds" })).toBeInTheDocument();
        expect(screen.queryByRole("slider")).not.toBeInTheDocument();
      } finally {
        dispose();
      }
    });

    it("supports Open/Stop/Close, debounced position slider when supported_features & 4 is set, and timer cancellation", async () => {
      vi.useFakeTimers();
      const { haClient, store } = createTestSetup({
        autoApply: false,
        stateOverrides: {
          "cover.demo_living_blinds": {
            entity_id: "cover.demo_living_blinds",
            state: "open",
            attributes: {
              friendly_name: "Living Blinds",
              current_position: 85,
              supported_features: 15,
            },
          },
        },
      });
      haClient.setDeferredServiceCalls(true);
      const dispose = await store.getState().initialize();

      try {
        const view = render(
          <DashboardProvider store={store} haClient={haClient}>
            <CoverControlPanel entityId="cover.demo_living_blinds" />
            <ToastHost />
          </DashboardProvider>,
        );

        const slider = screen.getByRole("slider", { name: /position/i });
        expect(slider).toHaveValue("85");

        // Rapid slider adjustments coalesce
        fireEvent.change(slider, { target: { value: "40" } });
        fireEvent.change(slider, { target: { value: "55" } });
        expect(screen.getByText("55%")).toBeInTheDocument();
        expect(haClient.getServiceCalls()).toHaveLength(0);

        await act(async () => {
          await vi.advanceTimersByTimeAsync(250);
        });
        expect(haClient.getServiceCalls()).toEqual([
          {
            domain: "cover",
            service: "set_cover_position",
            serviceData: { position: 55 },
            target: { entity_id: "cover.demo_living_blinds" },
          },
        ]);

        // Resolve and confirm 55%
        await act(async () => {
          haClient.getPendingServiceCalls()[0]?.resolve();
          haClient.setEntityState("cover.demo_living_blinds", {
            entity_id: "cover.demo_living_blinds",
            state: "open",
            attributes: {
              friendly_name: "Living Blinds",
              current_position: 55,
              supported_features: 15,
            },
            last_updated: "2026-12-09T12:02:00.000Z",
          });
        });

        // Slider change followed immediately by Stop cancels pending set_cover_position
        haClient.clearServiceCalls();
        fireEvent.change(slider, { target: { value: "20" } });
        const stopBtn = screen.getByRole("button", { name: "Stop" });
        fireEvent.click(stopBtn);
        expect(stopBtn).toHaveAttribute("aria-busy", "true");

        await act(async () => {
          await vi.advanceTimersByTimeAsync(300);
        });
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

        // Unmount cancels pending position slider timer
        haClient.clearServiceCalls();
        fireEvent.change(slider, { target: { value: "10" } });
        view.unmount();

        await act(async () => {
          await vi.advanceTimersByTimeAsync(300);
        });
        expect(haClient.getServiceCalls()).toHaveLength(0);
      } finally {
        dispose();
      }
    });

    it("uses 15s domain timeout without premature rollback at 3s-14s, and rolls back on failure/timeout", async () => {
      vi.useFakeTimers();
      const { haClient, store } = createTestSetup({
        autoApply: false,
        stateOverrides: {
          "cover.demo_living_blinds": {
            entity_id: "cover.demo_living_blinds",
            state: "open",
            attributes: {
              friendly_name: "Living Blinds",
              current_position: 85,
              supported_features: 15,
            },
          },
        },
      });
      haClient.setDeferredServiceCalls(true);
      const dispose = await store.getState().initialize();

      try {
        render(
          <DashboardProvider store={store} haClient={haClient}>
            <CoverControlPanel entityId="cover.demo_living_blinds" />
            <ToastHost />
          </DashboardProvider>,
        );

        const openBtn = screen.getByRole("button", { name: "Open Blinds" });
        fireEvent.click(openBtn);
        expect(screen.getByText("100%")).toBeInTheDocument();
        expect(openBtn).toHaveAttribute("aria-busy", "true");

        // Still pending at 3s, 10s, and 14.999s (no premature rollback)
        await act(async () => {
          await vi.advanceTimersByTimeAsync(14999);
        });
        expect(openBtn).toHaveAttribute("aria-busy", "true");
        expect(screen.getByText("100%")).toBeInTheDocument();
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();

        // Timeout at 15s rolls back to 85% and shows toast
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1);
        });
        expect(openBtn).toHaveAttribute("aria-busy", "false");
        expect(screen.getByText("85%")).toBeInTheDocument();
        expect(screen.getByRole("alert")).toHaveTextContent(
          "Living Blinds did not confirm within 15s; reverted to confirmed state.",
        );

        // Rejection rollback via Close Blinds
        fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Close" }));
        fireEvent.click(screen.getByRole("button", { name: "Close Blinds" }));
        expect(screen.getByText("0%")).toBeInTheDocument();

        await act(async () => {
          haClient.getPendingServiceCalls()[1]?.reject(new Error("Motor jammed"));
        });
        expect(screen.getByText("85%")).toBeInTheDocument();
        expect(screen.getByRole("alert")).toHaveTextContent("Motor jammed");
      } finally {
        dispose();
      }
    });
  });

  describe("Floorplan2DViewport -> ModalHost bridge -> Optimistic -> Rollback + ToastHost flow", () => {
    it("opens ClimateControlPanel from Living AC floorplan pin, applies optimistic update, and rolls back with error toast on failure", async () => {
      const { haClient, store } = createTestSetup({
        autoApply: false,
        stateOverrides: {
          "climate.demo_living_ac": {
            entity_id: "climate.demo_living_ac",
            state: "cool",
            attributes: {
              friendly_name: "Living AC",
              supported_features: 9,
              current_temperature: 23.5,
              temperature: 22,
              hvac_modes: ["off", "cool", "heat", "auto"],
              fan_mode: "auto",
              fan_modes: ["auto", "low", "high"],
            },
          },
        },
      });
      haClient.setDeferredServiceCalls(true);
      const dispose = await store.getState().initialize();

      try {
        render(
          <DashboardProvider store={store} haClient={haClient}>
            <TestViewportBridge />
            <TestModalBridge />
            <ToastHost />
          </DashboardProvider>,
        );

        const acPin = screen.getByRole("button", { name: /Living AC/i });
        fireEvent.click(acPin);

        const dialog = screen.getByRole("dialog", { name: "Living AC" });
        fireEvent.click(within(dialog).getByRole("button", { name: "Cooler (-1°C)" }));
        expect(within(dialog).getByText(/21°C/)).toBeInTheDocument();

        await act(async () => {
          haClient.getPendingServiceCalls()[0]?.reject(new Error("HVAC bridge error"));
        });

        expect(within(dialog).getByText(/22°C/)).toBeInTheDocument();
        expect(screen.getByRole("alert")).toHaveTextContent("HVAC bridge error");
      } finally {
        dispose();
      }
    });

    it("opens CoverControlPanel from Living Blinds floorplan pin, adjusts position optimistically, and rolls back with error toast on failure", async () => {
      vi.useFakeTimers();
      const { haClient, store } = createTestSetup({
        autoApply: false,
        stateOverrides: {
          "cover.demo_living_blinds": {
            entity_id: "cover.demo_living_blinds",
            state: "open",
            attributes: {
              friendly_name: "Living Blinds",
              current_position: 85,
              supported_features: 15,
            },
          },
        },
      });
      haClient.setDeferredServiceCalls(true);
      const dispose = await store.getState().initialize();

      try {
        render(
          <DashboardProvider store={store} haClient={haClient}>
            <TestViewportBridge />
            <TestModalBridge />
            <ToastHost />
          </DashboardProvider>,
        );

        const blindsPin = screen.getByRole("button", { name: /Living Blinds/i });
        fireEvent.click(blindsPin);

        const dialog = screen.getByRole("dialog", { name: "Living Blinds" });
        const slider = within(dialog).getByRole("slider", { name: /position/i });
        fireEvent.change(slider, { target: { value: "30" } });

        await act(async () => {
          await vi.advanceTimersByTimeAsync(250);
        });

        expect(within(dialog).getByText("30%")).toBeInTheDocument();
        expect(haClient.getServiceCalls()).toContainEqual({
          domain: "cover",
          service: "set_cover_position",
          serviceData: { position: 30 },
          target: { entity_id: "cover.demo_living_blinds" },
        });

        await act(async () => {
          haClient.getPendingServiceCalls()[0]?.reject(new Error("Shade motor fault"));
        });

        expect(within(dialog).getByText("85%")).toBeInTheDocument();
        expect((slider as HTMLInputElement).value).toBe("85");
        expect(screen.getByRole("alert")).toHaveTextContent("Shade motor fault");
      } finally {
        dispose();
      }
    });
  });

  describe("Optimistic engine & FakeHaClient climate/cover extensions", () => {
    it("computes deterministic patches for dual-setpoint climate and fan mode while leaving cover.stop_cover non-inventive", () => {
      const climateBase: HaEntityState = {
        entity_id: "climate.demo_living_ac",
        state: "heat_cool",
        attributes: { target_temp_low: 20, target_temp_high: 24, fan_mode: "auto" },
      };

      const dualPatch = computeOptimisticPatch(climateBase, "climate.demo_living_ac", {
        domain: "climate",
        service: "set_temperature",
        serviceData: { target_temp_low: 21, target_temp_high: 25 },
      });
      expect(dualPatch?.expectedState).toBe("heat_cool");
      expect(dualPatch?.expectedAttributes).toEqual({
        target_temp_low: 21,
        target_temp_high: 25,
      });
      expect(dualPatch?.optimisticEntity.attributes).toMatchObject({
        target_temp_low: 21,
        target_temp_high: 25,
      });

      const fanPatch = computeOptimisticPatch(climateBase, "climate.demo_living_ac", {
        domain: "climate",
        service: "set_fan_mode",
        serviceData: { fan_mode: "high" },
      });
      expect(fanPatch?.expectedState).toBe("heat_cool");
      expect(fanPatch?.expectedAttributes).toEqual({ fan_mode: "high" });

      const stopPatch = computeOptimisticPatch(
        {
          entity_id: "cover.demo_living_blinds",
          state: "open",
          attributes: { current_position: 60 },
        },
        "cover.demo_living_blinds",
        { domain: "cover", service: "stop_cover" },
      );
      expect(stopPatch).toBeNull();
    });

    it("applies cover.set_cover_position, cover.stop_cover, and climate.set_fan_mode in FakeHaClient autoApply mode", async () => {
      const client = new FakeHaClient({
        "cover.demo_living_blinds": {
          entity_id: "cover.demo_living_blinds",
          state: "open",
          attributes: { current_position: 80 },
        },
        "climate.demo_living_ac": {
          entity_id: "climate.demo_living_ac",
          state: "cool",
          attributes: { fan_mode: "auto", temperature: 22 },
        },
      });

      await client.callService({
        domain: "cover",
        service: "set_cover_position",
        serviceData: { position: 0 },
        target: { entity_id: "cover.demo_living_blinds" },
      });
      expect(client.getStates()["cover.demo_living_blinds"]?.state).toBe("closed");
      expect(client.getStates()["cover.demo_living_blinds"]?.attributes.current_position).toBe(0);

      await client.callService({
        domain: "cover",
        service: "set_cover_position",
        serviceData: { position: 42 },
        target: { entity_id: "cover.demo_living_blinds" },
      });
      expect(client.getStates()["cover.demo_living_blinds"]?.state).toBe("open");
      expect(client.getStates()["cover.demo_living_blinds"]?.attributes.current_position).toBe(42);

      await client.callService({
        domain: "cover",
        service: "stop_cover",
        target: { entity_id: "cover.demo_living_blinds" },
      });
      expect(client.getStates()["cover.demo_living_blinds"]?.state).toBe("open");
      expect(client.getStates()["cover.demo_living_blinds"]?.attributes.current_position).toBe(42);

      await client.callService({
        domain: "climate",
        service: "set_fan_mode",
        serviceData: { fan_mode: "low" },
        target: { entity_id: "climate.demo_living_ac" },
      });
      expect(client.getStates()["climate.demo_living_ac"]?.attributes.fan_mode).toBe("low");
    });
  });
});
