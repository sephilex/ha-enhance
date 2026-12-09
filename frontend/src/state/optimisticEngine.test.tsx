import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { FakeHaClient, type FakeHaClientOptions } from "../adapters/fakeHaClient";
import type { ConfigLoader, HaEntityState } from "../contracts";
import { DEMO_DASHBOARD_CONFIG, createDemoInitialStates } from "../demo/demoConfig";
import { DemoConfigLoader } from "../demo/demoConfigLoader";
import type { DashboardConfig } from "../schema/dashboardConfig";
import { createDashboardStore } from "./createDashboardStore";
import {
  computeOptimisticPatch,
  doesStateConfirmOverride,
  isStaleEntityUpdate,
  matchesOptimisticExpectation,
  resolveDomainTimeoutMs,
} from "./optimisticEngine";

function createTestDashboard(
  options: FakeHaClientOptions & {
    withSwitch?: boolean;
    initialOverrides?: Record<string, HaEntityState>;
  } = {},
) {
  const baseLoader = new DemoConfigLoader("/");
  const config: DashboardConfig = options.withSwitch
    ? {
        ...DEMO_DASHBOARD_CONFIG,
        entities: [
          ...DEMO_DASHBOARD_CONFIG.entities,
          {
            id: "demo-hall-switch",
            entityId: "switch.demo_hall_fan",
            floorId: "ground",
            kind: "switch",
            label: "Hall Fan",
            icon: "switch",
            quickControl: true,
            views: {
              v2d: { x: 0.56, y: 0.52 },
            },
          },
        ],
      }
    : DEMO_DASHBOARD_CONFIG;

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
    ...(options.withSwitch
      ? {
          "switch.demo_hall_fan": {
            entity_id: "switch.demo_hall_fan",
            state: "off",
            attributes: { friendly_name: "Hall Fan" },
          },
        }
      : {}),
    ...(options.initialOverrides ?? {}),
  };

  const haClient = new FakeHaClient(initialStates, {
    initialStatus: options.initialStatus ?? "disconnected",
    autoApply: options.autoApply ?? true,
  });
  haClient.setCameraCapabilities("camera.demo_front_porch", {
    snapshotUrl: baseLoader.resolveAssetUrl("demo/camera-porch.svg"),
    streamTypes: ["snapshot"],
  });

  return { configLoader, haClient };
}

describe("Optimistic Override Engine (#7)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("synchronously flips light (pin, overlay, sidebar) and switch before deferred callService resolves while keeping controls clickable", async () => {
    const user = userEvent.setup();
    const { configLoader, haClient } = createTestDashboard({
      withSwitch: true,
      autoApply: false,
    });
    haClient.setDeferredServiceCalls(true);

    render(<App haClient={haClient} configLoader={configLoader} />);
    await screen.findByText("Connected");

    const main = screen.getByRole("main");
    const sidebar = screen.getByRole("complementary");

    const kitchenPin = within(main).getByRole("button", { name: /Kitchen Island/i });
    const kitchenSidebarBtn = within(sidebar).getByRole("button", { name: /toggle Kitchen Island/i });
    const fanPin = within(main).getByRole("button", { name: /Hall Fan/i });
    const fanSidebarBtn = within(sidebar).getByRole("button", { name: /toggle Hall Fan/i });

    expect(kitchenPin).toHaveAttribute("aria-pressed", "false");
    expect(kitchenSidebarBtn).toHaveAttribute("aria-pressed", "false");
    expect(main.querySelector('[data-overlay-entity="light.demo_kitchen_island"]')).toBeNull();
    expect(fanPin).toHaveAttribute("aria-pressed", "false");
    expect(fanSidebarBtn).toHaveAttribute("aria-pressed", "false");

    await user.click(kitchenPin);

    // Synchronously flipped before deferred callService resolves
    expect(kitchenPin).toHaveAttribute("aria-pressed", "true");
    expect(kitchenPin).toHaveAttribute("aria-busy", "true");
    expect(kitchenPin).not.toBeDisabled();
    expect(kitchenSidebarBtn).toHaveAttribute("aria-pressed", "true");
    expect(kitchenSidebarBtn).toHaveAttribute("aria-busy", "true");
    expect(kitchenSidebarBtn).not.toBeDisabled();
    expect(
      main.querySelector('[data-overlay-entity="light.demo_kitchen_island"]'),
    ).not.toBeNull();

    await user.click(fanSidebarBtn);

    expect(fanPin).toHaveAttribute("aria-pressed", "true");
    expect(fanPin).toHaveAttribute("aria-busy", "true");
    expect(fanPin).not.toBeDisabled();
    expect(fanSidebarBtn).toHaveAttribute("aria-pressed", "true");
    expect(fanSidebarBtn).toHaveAttribute("aria-busy", "true");
    expect(fanSidebarBtn).not.toBeDisabled();

    expect(haClient.getPendingServiceCalls()).toHaveLength(2);
    expect(haClient.getServiceCalls()).toEqual([
      {
        domain: "light",
        service: "toggle",
        target: { entity_id: "light.demo_kitchen_island" },
      },
      {
        domain: "switch",
        service: "toggle",
        target: { entity_id: "switch.demo_hall_fan" },
      },
    ]);
  });

  it("keeps optimistic flip and aria-busy after deferred autoApply:false resolution until HA pushes matching confirmation", async () => {
    const user = userEvent.setup();
    const { configLoader, haClient } = createTestDashboard({
      withSwitch: true,
      autoApply: false,
    });
    haClient.setDeferredServiceCalls(true);

    render(<App haClient={haClient} configLoader={configLoader} />);
    await screen.findByText("Connected");

    const main = screen.getByRole("main");
    const kitchenPin = within(main).getByRole("button", { name: /Kitchen Island/i });
    await user.click(kitchenPin);

    expect(kitchenPin).toHaveAttribute("aria-pressed", "true");
    expect(kitchenPin).toHaveAttribute("aria-busy", "true");

    // Resolve service ACK without autoApply pushing HA state
    await act(async () => {
      haClient.getPendingServiceCalls()[0]?.resolve();
    });

    // Still optimistic and pending until HA confirms via state event
    expect(kitchenPin).toHaveAttribute("aria-pressed", "true");
    expect(kitchenPin).toHaveAttribute("aria-busy", "true");
    expect(
      main.querySelector('[data-overlay-entity="light.demo_kitchen_island"]'),
    ).not.toBeNull();

    // Push matching HA state confirmation
    act(() => {
      haClient.setEntityState("light.demo_kitchen_island", {
        entity_id: "light.demo_kitchen_island",
        state: "on",
        attributes: { friendly_name: "Kitchen Island", brightness: 180 },
        last_updated: "2026-12-09T10:01:00.000Z",
      });
    });

    expect(kitchenPin).toHaveAttribute("aria-pressed", "true");
    expect(kitchenPin).toHaveAttribute("aria-busy", "false");

    // Verify cover & climate optimistic flips + HA state confirmations inside ModalHost
    await user.click(within(main).getByRole("button", { name: /Living Blinds/i }));
    const blindsDialog = screen.getByRole("dialog");
    const closeBlindsBtn = within(blindsDialog).getByRole("button", { name: "Close Blinds" });
    await user.click(closeBlindsBtn);

    expect(within(blindsDialog).getByText("0%")).toBeInTheDocument();
    expect(closeBlindsBtn).toHaveAttribute("aria-busy", "true");

    await act(async () => {
      haClient.getPendingServiceCalls()[0]?.resolve();
    });
    expect(closeBlindsBtn).toHaveAttribute("aria-busy", "true");

    act(() => {
      haClient.setEntityState("cover.demo_living_blinds", {
        entity_id: "cover.demo_living_blinds",
        state: "closed",
        attributes: { friendly_name: "Living Blinds", current_position: 0 },
        last_updated: "2026-12-09T10:01:05.000Z",
      });
    });
    expect(closeBlindsBtn).toHaveAttribute("aria-busy", "false");
    await user.click(within(blindsDialog).getByRole("button", { name: "Close" }));

    // Climate temperature optimistic patch + confirmation
    await user.click(within(main).getByRole("button", { name: /Living AC/i }));
    const acDialog = screen.getByRole("dialog");
    const coolerBtn = within(acDialog).getByRole("button", { name: "Cooler (-1°C)" });
    await user.click(coolerBtn);

    expect(within(acDialog).getByText(/21°C/)).toBeInTheDocument();
    expect(coolerBtn).toHaveAttribute("aria-busy", "true");

    act(() => {
      haClient.setEntityState("climate.demo_living_ac", {
        entity_id: "climate.demo_living_ac",
        state: "cool",
        attributes: {
          friendly_name: "Living AC",
          current_temperature: 23.5,
          temperature: 21,
          hvac_modes: ["off", "cool", "heat", "auto"],
        },
        last_updated: "2026-12-09T10:01:10.000Z",
      });
    });
    expect(coolerBtn).toHaveAttribute("aria-busy", "false");
  });

  it("enforces per-domain timeouts (light 3000ms vs cover 15000ms)", async () => {
    vi.useFakeTimers();
    const { configLoader, haClient } = createTestDashboard({ autoApply: false });
    haClient.setDeferredServiceCalls(true);

    render(<App haClient={haClient} configLoader={configLoader} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByText("Connected")).toBeInTheDocument();

    const main = screen.getByRole("main");
    const kitchenPin = within(main).getByRole("button", { name: /Kitchen Island/i });
    const blindsPin = within(main).getByRole("button", { name: /Living Blinds/i });

    // Open cover modal and issue Close Blinds at t = 0
    fireEvent.click(blindsPin);
    const dialog = screen.getByRole("dialog");
    const closeBlindsBtn = within(dialog).getByRole("button", { name: "Close Blinds" });
    fireEvent.click(closeBlindsBtn);
    expect(within(dialog).getByText("0%")).toBeInTheDocument();
    expect(closeBlindsBtn).toHaveAttribute("aria-busy", "true");

    // Also toggle light at t = 0
    fireEvent.click(kitchenPin);
    expect(kitchenPin).toHaveAttribute("aria-pressed", "true");
    expect(kitchenPin).toHaveAttribute("aria-busy", "true");

    // Advance 2999ms: both light and cover must still be pending
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2999);
    });
    expect(kitchenPin).toHaveAttribute("aria-busy", "true");
    expect(closeBlindsBtn).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    // Advance 1ms (3000ms total): light times out & reverts, while cover stays pending!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(kitchenPin).toHaveAttribute("aria-busy", "false");
    expect(kitchenPin).toHaveAttribute("aria-pressed", "false");
    expect(main.querySelector('[data-overlay-entity="light.demo_kitchen_island"]')).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Kitchen Island did not confirm within 3s; reverted to confirmed state.",
    );

    // Cover is STILL pending at 3000ms and even at 14999ms!
    expect(closeBlindsBtn).toHaveAttribute("aria-busy", "true");
    expect(within(dialog).getByText("0%")).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(11999);
    });
    expect(closeBlindsBtn).toHaveAttribute("aria-busy", "true");

    // At 15000ms total, cover times out & rolls back to 85% (earlier light toast auto-dismissed after 8s)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(closeBlindsBtn).toHaveAttribute("aria-busy", "false");
    expect(within(dialog).getByText("85%")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Living Blinds did not confirm within 15s; reverted to confirmed state.",
    );

    // Also verify cover can still confirm cleanly between 3000ms and 15000ms (e.g. at 5000ms)
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Close" }));
    fireEvent.click(closeBlindsBtn);
    expect(closeBlindsBtn).toHaveAttribute("aria-busy", "true");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(closeBlindsBtn).toHaveAttribute("aria-busy", "true");
    act(() => {
      haClient.setEntityState("cover.demo_living_blinds", {
        entity_id: "cover.demo_living_blinds",
        state: "closed",
        attributes: { friendly_name: "Living Blinds", current_position: 0 },
        last_updated: "2026-12-09T10:02:00.000Z",
      });
    });
    expect(closeBlindsBtn).toHaveAttribute("aria-busy", "false");
    expect(within(dialog).getByText("0%")).toBeInTheDocument();
  });

  it("renders localized zh-CN rollback/timeout/disconnect toasts and restores focus on Close dismissal", async () => {
    vi.useFakeTimers();
    const { configLoader, haClient } = createTestDashboard({ autoApply: false });
    haClient.setDeferredServiceCalls(true);

    render(<App haClient={haClient} configLoader={configLoader} locale="zh-CN" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    const region = screen.getByRole("region", { name: "通知" });
    const main = screen.getByRole("main");
    const livingPin = within(main).getByRole("button", { name: /Living Ceiling/i });
    const kitchenPin = within(main).getByRole("button", { name: /Kitchen Island/i });

    fireEvent.click(livingPin);
    act(() => {
      kitchenPin.focus();
    });
    fireEvent.click(kitchenPin);

    await act(async () => {
      haClient.getPendingServiceCalls()[0]?.reject(new Error("网关不可达"));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });

    const alerts = within(region).getAllByRole("alert");
    expect(alerts).toHaveLength(2);
    expect(alerts[0]).toHaveTextContent(
      "「Living Ceiling」控制失败（网关不可达），已恢复上次确认状态。",
    );
    expect(alerts[1]).toHaveTextContent(
      "「Kitchen Island」在 3 秒内未收到状态确认，已回滚。",
    );

    // Dismissing focused first toast moves focus to second toast's Close button
    const firstClose = within(alerts[0]).getByRole("button", { name: "关闭" });
    const secondClose = within(alerts[1]).getByRole("button", { name: "关闭" });
    act(() => {
      firstClose.focus();
    });
    expect(firstClose).toHaveFocus();

    fireEvent.click(firstClose);
    expect(secondClose).toHaveFocus();

    // Dismissing remaining focused toast restores focus to prior focused outside element (kitchenPin)
    fireEvent.click(secondClose);
    expect(within(region).queryAllByRole("alert")).toHaveLength(0);
    expect(kitchenPin).toHaveFocus();
  });

  it("pauses toast auto-dismiss while focused and dismisses after blur", async () => {
    vi.useFakeTimers();
    const { configLoader, haClient } = createTestDashboard({ autoApply: false });
    haClient.setDeferredServiceCalls(true);

    render(<App haClient={haClient} configLoader={configLoader} locale="zh-CN" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    const region = screen.getByRole("region", { name: "通知" });
    const main = screen.getByRole("main");
    const livingPin = within(main).getByRole("button", { name: /Living Ceiling/i });

    fireEvent.click(livingPin);
    act(() => {
      haClient.simulateDisconnect();
    });

    const disconnectAlert = within(region).getByRole("alert");
    expect(disconnectAlert).toHaveTextContent(
      "连接已断开，「Living Ceiling」已恢复上次确认状态。",
    );

    const disconnectClose = within(disconnectAlert).getByRole("button", { name: "关闭" });
    act(() => {
      disconnectClose.focus();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
    });
    expect(within(region).getByRole("alert")).toBeInTheDocument();

    act(() => {
      livingPin.focus();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8500);
    });
    expect(within(region).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("integrates popover='manual' and ariaNotify without double-announcing via role='alert'", async () => {
    const ariaNotifySpy = vi.fn();
    Object.defineProperty(document, "ariaNotify", {
      configurable: true,
      writable: true,
      value: ariaNotifySpy,
    });

    const showPopoverSpy = vi.fn();
    const hidePopoverSpy = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "popover", {
      configurable: true,
      writable: true,
      value: "manual",
    });
    Object.defineProperty(HTMLElement.prototype, "showPopover", {
      configurable: true,
      writable: true,
      value: showPopoverSpy,
    });
    Object.defineProperty(HTMLElement.prototype, "hidePopover", {
      configurable: true,
      writable: true,
      value: hidePopoverSpy,
    });

    try {
      const user = userEvent.setup();
      const { configLoader, haClient } = createTestDashboard({ autoApply: false });
      haClient.setDeferredServiceCalls(true);

      render(<App haClient={haClient} configLoader={configLoader} />);
      await screen.findByText("Connected");

      const region = screen.getByRole("region", { name: "Notifications" });
      expect(region.querySelector('[popover="manual"]')).not.toBeNull();

      const main = screen.getByRole("main");
      await user.click(within(main).getByRole("button", { name: /Living Ceiling/i }));
      await act(async () => {
        haClient.getPendingServiceCalls()[0]?.reject(new Error("Bridge down"));
      });

      expect(ariaNotifySpy).toHaveBeenCalledTimes(1);
      expect(showPopoverSpy).toHaveBeenCalledTimes(1);
      // Uses non-live role="group" when ariaNotify is available to avoid duplicate live-region announcements
      expect(within(region).queryByRole("alert")).not.toBeInTheDocument();
      expect(within(region).queryByRole("status")).not.toBeInTheDocument();
      const toastGroup = within(region).getByRole("group");
      expect(toastGroup).toHaveTextContent(/Bridge down/);

      await user.click(within(toastGroup).getByRole("button", { name: "Close" }));
      expect(hidePopoverSpy).toHaveBeenCalledTimes(1);
    } finally {
      delete (document as Document & { ariaNotify?: unknown }).ariaNotify;
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).popover;
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).showPopover;
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).hidePopover;
    }
  });

  it("handles rapid double-tap race safely: preserves latest flip, ignores intermediate state & stale rejection, and confirms final state", async () => {
    const user = userEvent.setup();
    const { configLoader, haClient } = createTestDashboard({
      autoApply: false,
      initialOverrides: {
        "light.demo_living_ceiling": {
          entity_id: "light.demo_living_ceiling",
          state: "on",
          attributes: { friendly_name: "Living Ceiling", brightness: 215 },
          last_updated: "2026-12-09T10:00:00.000Z",
        },
      },
    });
    haClient.setDeferredServiceCalls(true);

    render(<App haClient={haClient} configLoader={configLoader} />);
    await screen.findByText("Connected");

    const main = screen.getByRole("main");
    const livingPin = within(main).getByRole("button", { name: /Living Ceiling/i });
    expect(livingPin).toHaveAttribute("aria-pressed", "true");

    // Tap 1: on -> off
    await user.click(livingPin);
    expect(livingPin).toHaveAttribute("aria-pressed", "false");
    expect(livingPin).toHaveAttribute("aria-busy", "true");
    expect(main.querySelector('[data-overlay-entity="light.demo_living_ceiling"]')).toBeNull();

    // Immediate Tap 2 while Tap 1 still pending: off -> on
    await user.click(livingPin);
    expect(livingPin).toHaveAttribute("aria-pressed", "true");
    expect(livingPin).toHaveAttribute("aria-busy", "true");
    expect(
      main.querySelector('[data-overlay-entity="light.demo_living_ceiling"]'),
    ).not.toBeNull();

    const pending = haClient.getPendingServiceCalls();
    expect(pending).toHaveLength(2);

    // Tap 1 intermediate "off" HA event arrives -> must NOT revert UI back to off
    act(() => {
      haClient.setEntityState("light.demo_living_ceiling", {
        entity_id: "light.demo_living_ceiling",
        state: "off",
        attributes: { friendly_name: "Living Ceiling", brightness: 0 },
        last_updated: "2026-12-09T10:00:01.000Z",
      });
    });
    expect(livingPin).toHaveAttribute("aria-pressed", "true");
    expect(livingPin).toHaveAttribute("aria-busy", "true");
    expect(
      main.querySelector('[data-overlay-entity="light.demo_living_ceiling"]'),
    ).not.toBeNull();

    // Stale rejection of Tap 1 must NOT cancel Tap 2 or emit a false error toast
    await act(async () => {
      pending[0]?.reject(new Error("First call timed out on bridge"));
    });
    expect(livingPin).toHaveAttribute("aria-pressed", "true");
    expect(livingPin).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    // Tap 2 resolves and confirms "on"
    await act(async () => {
      pending[1]?.resolve();
      haClient.setEntityState("light.demo_living_ceiling", {
        entity_id: "light.demo_living_ceiling",
        state: "on",
        attributes: { friendly_name: "Living Ceiling", brightness: 215 },
        last_updated: "2026-12-09T10:00:02.000Z",
      });
    });

    expect(livingPin).toHaveAttribute("aria-pressed", "true");
    expect(livingPin).toHaveAttribute("aria-busy", "false");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("applies custom optimisticTimeouts overrides passed through AppProps", async () => {
    vi.useFakeTimers();
    const { configLoader, haClient } = createTestDashboard({ autoApply: false });
    haClient.setDeferredServiceCalls(true);

    render(
      <App
        haClient={haClient}
        configLoader={configLoader}
        optimisticTimeouts={{ light: 1000 }}
      />,
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    const main = screen.getByRole("main");
    const kitchenPin = within(main).getByRole("button", { name: /Kitchen Island/i });
    fireEvent.click(kitchenPin);
    expect(kitchenPin).toHaveAttribute("aria-pressed", "true");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(kitchenPin).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Kitchen Island did not confirm within 1s; reverted to confirmed state.",
    );
  });

  it("ignores stale pre-dispatch snapshots during double-tap and prevents older last_updated events from regressing UI state", async () => {
    const user = userEvent.setup();
    const { configLoader, haClient } = createTestDashboard({
      autoApply: false,
      initialOverrides: {
        "light.demo_living_ceiling": {
          entity_id: "light.demo_living_ceiling",
          state: "on",
          attributes: { friendly_name: "Living Ceiling", brightness: 215 },
          last_updated: "2026-12-09T10:00:05.000Z",
        },
      },
    });
    haClient.setDeferredServiceCalls(true);

    render(<App haClient={haClient} configLoader={configLoader} />);
    await screen.findByText("Connected");

    const main = screen.getByRole("main");
    const livingPin = within(main).getByRole("button", { name: /Living Ceiling/i });

    // Rapid double-tap on -> off -> on (pending token expects "on" after T0=10:00:05Z)
    await user.click(livingPin);
    await user.click(livingPin);
    expect(livingPin).toHaveAttribute("aria-busy", "true");
    expect(livingPin).toHaveAttribute("aria-pressed", "true");

    // Pre-dispatch / same-timestamp stale "on" snapshot must NOT clear pending token
    act(() => {
      haClient.setEntityState("light.demo_living_ceiling", {
        entity_id: "light.demo_living_ceiling",
        state: "on",
        attributes: { friendly_name: "Living Ceiling", brightness: 215 },
        last_updated: "2026-12-09T10:00:05.000Z",
      });
    });
    expect(livingPin).toHaveAttribute("aria-busy", "true");

    // Even strictly older snapshot ("off" at 10:00:02Z) must NOT regress confirmed or confirm
    act(() => {
      haClient.setEntityState("light.demo_living_ceiling", {
        entity_id: "light.demo_living_ceiling",
        state: "off",
        attributes: { friendly_name: "Living Ceiling", brightness: 0 },
        last_updated: "2026-12-09T10:00:02.000Z",
      });
    });
    expect(livingPin).toHaveAttribute("aria-busy", "true");
    expect(livingPin).toHaveAttribute("aria-pressed", "true");

    // Newer confirmed "on" at 10:00:08Z settles pending token
    act(() => {
      haClient.setEntityState("light.demo_living_ceiling", {
        entity_id: "light.demo_living_ceiling",
        state: "on",
        attributes: { friendly_name: "Living Ceiling", brightness: 215 },
        last_updated: "2026-12-09T10:00:08.000Z",
      });
    });
    expect(livingPin).toHaveAttribute("aria-busy", "false");
    expect(livingPin).toHaveAttribute("aria-pressed", "true");

    // Older out-of-order "off" snapshot (10:00:06Z < 10:00:08Z) after confirmation must NOT regress UI
    act(() => {
      haClient.setEntityState("light.demo_living_ceiling", {
        entity_id: "light.demo_living_ceiling",
        state: "off",
        attributes: { friendly_name: "Living Ceiling", brightness: 0 },
        last_updated: "2026-12-09T10:00:06.000Z",
      });
    });
    expect(livingPin).toHaveAttribute("aria-pressed", "true");
    expect(
      main.querySelector('[data-overlay-entity="light.demo_living_ceiling"]'),
    ).not.toBeNull();
  });

  it("rolls back mid-flight optimistic state on disconnect, cancels timer, and ignores late promise rejection", async () => {
    vi.useFakeTimers();
    const { configLoader, haClient } = createTestDashboard({ autoApply: false });
    haClient.setDeferredServiceCalls(true);

    render(<App haClient={haClient} configLoader={configLoader} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByText("Connected")).toBeInTheDocument();

    const main = screen.getByRole("main");
    const kitchenPin = within(main).getByRole("button", { name: /Kitchen Island/i });
    fireEvent.click(kitchenPin);
    expect(kitchenPin).toHaveAttribute("aria-pressed", "true");
    expect(kitchenPin).toHaveAttribute("aria-busy", "true");
    expect(
      main.querySelector('[data-overlay-entity="light.demo_kitchen_island"]'),
    ).not.toBeNull();

    // Connection drops mid-flight
    act(() => {
      haClient.simulateDisconnect();
    });

    expect(screen.getByText("Disconnected")).toBeInTheDocument();
    expect(kitchenPin).toHaveAttribute("aria-pressed", "false");
    expect(kitchenPin).toHaveAttribute("aria-busy", "false");
    expect(main.querySelector('[data-overlay-entity="light.demo_kitchen_island"]')).toBeNull();

    const alertsAfterDisconnect = screen.getAllByRole("alert");
    expect(alertsAfterDisconnect).toHaveLength(1);
    expect(alertsAfterDisconnect[0]).toHaveTextContent(
      "Connection lost before Kitchen Island confirmed; reverted to confirmed state.",
    );

    // Late rejection of abandoned promise must NOT add a duplicate toast
    await act(async () => {
      haClient.getPendingServiceCalls()[0]?.reject(new Error("Socket closed"));
    });
    expect(screen.getAllByRole("alert")).toHaveLength(1);

    // Advancing past 3000ms must NOT fire a cancelled timeout toast
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3500);
    });
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });

  it("applies late physical HA state confirmation cleanly after an optimistic timeout rollback", async () => {
    vi.useFakeTimers();
    const { configLoader, haClient } = createTestDashboard({ autoApply: false });
    haClient.setDeferredServiceCalls(true);

    render(<App haClient={haClient} configLoader={configLoader} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    const main = screen.getByRole("main");
    const kitchenPin = within(main).getByRole("button", { name: /Kitchen Island/i });
    fireEvent.click(kitchenPin);
    expect(kitchenPin).toHaveAttribute("aria-pressed", "true");

    // Times out at 3000ms and rolls back to "off"
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(kitchenPin).toHaveAttribute("aria-pressed", "false");
    expect(kitchenPin).toHaveAttribute("aria-busy", "false");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Kitchen Island did not confirm within 3s; reverted to confirmed state.",
    );

    // Later physical HA confirmation arrives ("on")
    act(() => {
      haClient.setEntityState("light.demo_kitchen_island", {
        entity_id: "light.demo_kitchen_island",
        state: "on",
        attributes: { friendly_name: "Kitchen Island", brightness: 220 },
        last_updated: "2026-12-09T10:05:00.000Z",
      });
    });

    expect(kitchenPin).toHaveAttribute("aria-pressed", "true");
    expect(kitchenPin).toHaveAttribute("aria-busy", "false");
    expect(
      main.querySelector('[data-overlay-entity="light.demo_kitchen_island"]'),
    ).not.toBeNull();
  });

  it("supports domain patches (turn_on/turn_off/set_cover_position/set_hvac_mode/unknown), avoids toggling unknown states, and guards stale confirmations", () => {
    expect(resolveDomainTimeoutMs("light")).toBe(3000);
    expect(resolveDomainTimeoutMs("cover")).toBe(15000);
    expect(resolveDomainTimeoutMs("climate")).toBe(6000);
    expect(resolveDomainTimeoutMs("vacuum")).toBe(5000);
    expect(resolveDomainTimeoutMs("light", { light: 0, default: 2500 })).toBe(2500);
    expect(resolveDomainTimeoutMs("light", { light: 1200 })).toBe(1200);

    expect(
      computeOptimisticPatch(
        { entity_id: "light.demo_unknown", state: "unavailable", attributes: {} },
        "light.demo_unknown",
        { domain: "light", service: "toggle", target: { entity_id: "light.demo_unknown" } },
      ),
    ).toBeNull();

    const lightState: HaEntityState = {
      entity_id: "light.demo_kitchen_island",
      state: "off",
      attributes: { brightness: 0 },
      last_updated: "2026-12-09T10:00:00.000Z",
    };
    const turnOnPatch = computeOptimisticPatch(lightState, "light.demo_kitchen_island", {
      domain: "light",
      service: "turn_on",
      serviceData: { brightness: 190, color_temp_kelvin: 3200 },
    });
    expect(turnOnPatch?.expectedState).toBe("on");
    expect(turnOnPatch?.expectedAttributes).toEqual({
      brightness: 190,
      color_temp_kelvin: 3200,
    });

    const coverPatch = computeOptimisticPatch(undefined, "cover.demo_living_blinds", {
      domain: "cover",
      service: "set_cover_position",
      serviceData: { position: 45 },
    });
    expect(coverPatch?.expectedState).toBe("open");
    expect(coverPatch?.expectedAttributes).toEqual({ current_position: 45 });

    const climateModePatch = computeOptimisticPatch(undefined, "climate.demo_living_ac", {
      domain: "climate",
      service: "set_hvac_mode",
      serviceData: { hvac_mode: "heat" },
    });
    expect(climateModePatch?.expectedState).toBe("heat");

    expect(
      computeOptimisticPatch(lightState, "script.demo_scene", {
        domain: "script",
        service: "turn_on",
      }),
    ).toBeNull();

    expect(
      isStaleEntityUpdate(
        { ...lightState, last_updated: "2026-12-09T09:59:59.000Z" },
        lightState,
      ),
    ).toBe(true);
    expect(
      isStaleEntityUpdate(
        { ...lightState, last_updated: "2026-12-09T10:00:01.000Z" },
        lightState,
      ),
    ).toBe(false);

    expect(
      doesStateConfirmOverride(
        {
          entity_id: "light.demo_living_ceiling",
          state: "on",
          attributes: {},
          last_updated: "2026-12-09T10:00:00.000Z",
        },
        {
          entityId: "light.demo_living_ceiling",
          token: "op-2",
          domain: "light",
          label: "Living Ceiling",
          timeoutMs: 3000,
          optimisticEntity: {
            entity_id: "light.demo_living_ceiling",
            state: "on",
            attributes: {},
          },
          expectedState: "on",
          expectedAttributes: {},
          previousConfirmedState: "on",
          previousConfirmedUpdatedAt: "2026-12-09T10:00:00.000Z",
          sawIntermediateMismatch: false,
        },
        {
          entity_id: "light.demo_living_ceiling",
          state: "on",
          attributes: {},
          last_updated: "2026-12-09T10:00:00.000Z",
        },
      ),
    ).toBe(false);
  });

  it("supports switch optimistic toggling inside ModalHost", async () => {
    const user = userEvent.setup();
    const { configLoader, haClient } = createTestDashboard({
      withSwitch: true,
      autoApply: false,
    });
    haClient.setDeferredServiceCalls(true);

    render(<App haClient={haClient} configLoader={configLoader} />);
    await screen.findByText("Connected");

    const sidebar = screen.getByRole("complementary");
    await user.click(within(sidebar).getByRole("button", { name: /Control Hall Fan/i }));

    const dialog = screen.getByRole("dialog");
    const modalToggleBtn = within(dialog).getByRole("button", { name: "Turn On" });
    await user.click(modalToggleBtn);

    expect(within(dialog).getByRole("button", { name: "Turn Off" })).toHaveAttribute(
      "aria-busy",
      "true",
    );
    expect(within(dialog).getByRole("button", { name: "Turn Off" })).not.toBeDisabled();
  });

  it("tracks non-optimistic service calls as pending without inventing entity state", async () => {
    const { configLoader, haClient } = createTestDashboard({ autoApply: false });
    haClient.setDeferredServiceCalls(true);

    const store = createDashboardStore(haClient, configLoader);
    const dispose = await store.getState().initialize();
    try {
      const pendingPromise = store.getState().callEntityService("script.demo_night", {
        domain: "script",
        service: "turn_on",
        target: { entity_id: "script.demo_night" },
      });

      expect(store.getState().pendingEntityIds["script.demo_night"]).toBe(true);
      expect(store.getState().pendingTokens["script.demo_night"]).toBeDefined();
      expect(store.getState().entities["script.demo_night"]).toBeUndefined();

      const scriptCall = haClient
        .getPendingServiceCalls()
        .find((c) => c.params.domain === "script");
      await act(async () => {
        scriptCall?.resolve();
        await pendingPromise;
      });

      expect(store.getState().pendingEntityIds["script.demo_night"]).toBeUndefined();
    } finally {
      dispose();
    }
  });

  it("applies numeric HA rounding/conversion tolerances in matchesOptimisticExpectation and rejects out-of-tolerance values", () => {
    // Brightness: <= 3
    expect(
      matchesOptimisticExpectation(
        { entity_id: "light.demo_living_ceiling", state: "on", attributes: { brightness: 161 } },
        "on",
        { brightness: 160 },
      ),
    ).toBe(true);
    expect(
      matchesOptimisticExpectation(
        { entity_id: "light.demo_living_ceiling", state: "on", attributes: { brightness: 170 } },
        "on",
        { brightness: 160 },
      ),
    ).toBe(false);

    // Color temp kelvin: mired diff <= 1.5 when both > 0
    expect(
      matchesOptimisticExpectation(
        { entity_id: "light.demo_living_ceiling", state: "on", attributes: { color_temp_kelvin: 5102 } },
        "on",
        { color_temp_kelvin: 5100 },
      ),
    ).toBe(true);
    expect(
      matchesOptimisticExpectation(
        { entity_id: "light.demo_living_ceiling", state: "on", attributes: { color_temp_kelvin: 4000 } },
        "on",
        { color_temp_kelvin: 5100 },
      ),
    ).toBe(false);

    // Cover position: <= 2
    expect(
      matchesOptimisticExpectation(
        { entity_id: "cover.demo_living_blinds", state: "open", attributes: { current_position: 39 } },
        "open",
        { current_position: 40 },
      ),
    ).toBe(true);
    expect(
      matchesOptimisticExpectation(
        { entity_id: "cover.demo_living_blinds", state: "open", attributes: { current_position: 50 } },
        "open",
        { current_position: 40 },
      ),
    ).toBe(false);

    // Climate temperature & dual setpoints: max(0.25, step / 2)
    expect(
      matchesOptimisticExpectation(
        { entity_id: "climate.demo_living_ac", state: "cool", attributes: { temperature: 22.2 } },
        "cool",
        { temperature: 22 },
      ),
    ).toBe(true);
    expect(
      matchesOptimisticExpectation(
        {
          entity_id: "climate.demo_living_ac",
          state: "heat_cool",
          attributes: { target_temp_low: 19.5, target_temp_high: 24.5, target_temp_step: 1 },
        },
        "heat_cool",
        { target_temp_low: 19, target_temp_high: 25 },
      ),
    ).toBe(true);
    expect(
      matchesOptimisticExpectation(
        { entity_id: "climate.demo_living_ac", state: "cool", attributes: { temperature: 24 } },
        "cool",
        { temperature: 22 },
      ),
    ).toBe(false);

    // Non-numeric attributes remain exact
    expect(
      matchesOptimisticExpectation(
        { entity_id: "climate.demo_living_ac", state: "cool", attributes: { fan_mode: "low" } },
        "cool",
        { fan_mode: "high" },
      ),
    ).toBe(false);
  });

  it("confirms in-tolerance HA updates without timeout toast and rolls back out-of-tolerance updates on timeout", async () => {
    vi.useFakeTimers();
    const { configLoader, haClient } = createTestDashboard({ autoApply: false });
    haClient.setDeferredServiceCalls(true);

    const store = createDashboardStore(haClient, configLoader);
    const dispose = await store.getState().initialize();

    try {
      // 1) In-tolerance confirmations across light brightness/CCT, cover position, and climate temp
      await act(async () => {
        void store.getState().callEntityService("light.demo_living_ceiling", {
          domain: "light",
          service: "turn_on",
          serviceData: { brightness: 160, color_temp_kelvin: 5100 },
          target: { entity_id: "light.demo_living_ceiling" },
        });
        void store.getState().callEntityService("cover.demo_living_blinds", {
          domain: "cover",
          service: "set_cover_position",
          serviceData: { position: 40 },
          target: { entity_id: "cover.demo_living_blinds" },
        });
        void store.getState().callEntityService("climate.demo_living_ac", {
          domain: "climate",
          service: "set_temperature",
          serviceData: { temperature: 22 },
          target: { entity_id: "climate.demo_living_ac" },
        });
      });

      act(() => {
        haClient.setEntityState("light.demo_living_ceiling", {
          entity_id: "light.demo_living_ceiling",
          state: "on",
          attributes: { brightness: 161, color_temp_kelvin: 5102 },
          last_updated: "2026-12-09T11:00:00.000Z",
        });
        haClient.setEntityState("cover.demo_living_blinds", {
          entity_id: "cover.demo_living_blinds",
          state: "open",
          attributes: { current_position: 39 },
          last_updated: "2026-12-09T11:00:00.000Z",
        });
        haClient.setEntityState("climate.demo_living_ac", {
          entity_id: "climate.demo_living_ac",
          state: "cool",
          attributes: { temperature: 22.2 },
          last_updated: "2026-12-09T11:00:00.000Z",
        });
      });

      expect(store.getState().pendingEntityIds["light.demo_living_ceiling"]).toBeUndefined();
      expect(store.getState().pendingEntityIds["cover.demo_living_blinds"]).toBeUndefined();
      expect(store.getState().pendingEntityIds["climate.demo_living_ac"]).toBeUndefined();
      expect(store.getState().toasts).toEqual([]);

      // 2) Out-of-tolerance values stay pending and roll back on domain timeout
      await act(async () => {
        void store.getState().callEntityService("light.demo_living_ceiling", {
          domain: "light",
          service: "turn_on",
          serviceData: { brightness: 160 },
          target: { entity_id: "light.demo_living_ceiling" },
        });
        void store.getState().callEntityService("cover.demo_living_blinds", {
          domain: "cover",
          service: "set_cover_position",
          serviceData: { position: 40 },
          target: { entity_id: "cover.demo_living_blinds" },
        });
        void store.getState().callEntityService("climate.demo_living_ac", {
          domain: "climate",
          service: "set_temperature",
          serviceData: { temperature: 22 },
          target: { entity_id: "climate.demo_living_ac" },
        });
      });

      act(() => {
        haClient.injectStates({
          "light.demo_living_ceiling": {
            entity_id: "light.demo_living_ceiling",
            state: "on",
            attributes: { brightness: 170, color_temp_kelvin: 5102 },
            last_updated: "2026-12-09T11:01:00.000Z",
          },
          "cover.demo_living_blinds": {
            entity_id: "cover.demo_living_blinds",
            state: "open",
            attributes: { current_position: 50 },
            last_updated: "2026-12-09T11:01:00.000Z",
          },
          "climate.demo_living_ac": {
            entity_id: "climate.demo_living_ac",
            state: "cool",
            attributes: { temperature: 24 },
            last_updated: "2026-12-09T11:01:00.000Z",
          },
        });
      });

      expect(store.getState().pendingEntityIds["light.demo_living_ceiling"]).toBe(true);
      expect(store.getState().pendingEntityIds["cover.demo_living_blinds"]).toBe(true);
      expect(store.getState().pendingEntityIds["climate.demo_living_ac"]).toBe(true);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(15000);
      });

      expect(store.getState().pendingEntityIds["light.demo_living_ceiling"]).toBeUndefined();
      expect(store.getState().pendingEntityIds["cover.demo_living_blinds"]).toBeUndefined();
      expect(store.getState().pendingEntityIds["climate.demo_living_ac"]).toBeUndefined();
      expect(store.getState().entities["light.demo_living_ceiling"]?.attributes.brightness).toBe(170);
      expect(store.getState().entities["cover.demo_living_blinds"]?.attributes.current_position).toBe(50);
      expect(store.getState().entities["climate.demo_living_ac"]?.attributes.temperature).toBe(24);
      expect(store.getState().toasts.length).toBeGreaterThanOrEqual(3);
    } finally {
      dispose();
    }
  });
});
