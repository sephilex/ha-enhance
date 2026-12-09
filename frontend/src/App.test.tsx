import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import App from "./App";
import type { ConfigLoader, ViewportSlotProps } from "./contracts";
import { DemoConfigLoader, createDemoHaClient } from "./demo/demoConfigLoader";
import { useDashboardStore } from "./state/DashboardContext";

function Dummy3DViewport({ activeFloorId, onSelectFloor }: ViewportSlotProps) {
  return (
    <div data-testid="dummy-3d-viewport">
      <p>3D Viewport Active Floor: {activeFloorId}</p>
      <button type="button" onClick={() => onSelectFloor("ground")}>
        3D Switch Ground
      </button>
      <button type="button" onClick={() => onSelectFloor("upper")}>
        3D Switch Upper
      </button>
    </div>
  );
}

describe("Walking skeleton dashboard E2E", () => {
  it("boots demo mode, switches floors, toggles a light, updates visible state, and records HA service call", async () => {
    const user = userEvent.setup();
    const configLoader = new DemoConfigLoader("/");
    const haClient = createDemoHaClient(configLoader);

    render(<App haClient={haClient} configLoader={configLoader} />);

    expect(
      await screen.findByRole("heading", { level: 1, name: "HA Enhance Demo" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Connected")).toBeInTheDocument();

    const floorNav = screen.getByRole("navigation", { name: "Floors" });
    const groundButton = within(floorNav).getByRole("button", { name: "Ground Floor" });
    const upperButton = within(floorNav).getByRole("button", { name: "Upper Floor" });

    expect(groundButton).toHaveAttribute("aria-current", "page");
    expect(upperButton).not.toHaveAttribute("aria-current", "page");

    const main = screen.getByRole("main");
    expect(
      within(main).getByRole("img", { name: "Ground Floor floorplan" }),
    ).toBeInTheDocument();
    expect(within(main).getByRole("button", { name: /Living Ceiling/i })).toBeInTheDocument();
    expect(within(main).queryByRole("button", { name: /Studio Desk/i })).not.toBeInTheDocument();

    await user.click(upperButton);

    expect(upperButton).toHaveAttribute("aria-current", "page");
    expect(groundButton).not.toHaveAttribute("aria-current", "page");
    expect(
      within(main).getByRole("img", { name: "Upper Floor floorplan" }),
    ).toBeInTheDocument();

    const studioPin = within(main).getByRole("button", { name: /Studio Desk/i });
    expect(studioPin).toHaveAttribute("aria-pressed", "false");
    expect(main.querySelector('[data-overlay-entity="light.demo_studio_desk"]')).toBeNull();

    await user.click(studioPin);

    expect(studioPin).toHaveAttribute("aria-pressed", "true");
    expect(
      main.querySelector('[data-overlay-entity="light.demo_studio_desk"]'),
    ).not.toBeNull();
    expect(haClient.getServiceCalls()).toContainEqual({
      domain: "light",
      service: "toggle",
      target: { entity_id: "light.demo_studio_desk" },
    });
  });

  it("synchronizes floor switching bidirectionally between sidebar and a custom viewport in MainCanvasSlot", async () => {
    const user = userEvent.setup();
    const configLoader = new DemoConfigLoader("/");
    const haClient = createDemoHaClient(configLoader);

    render(
      <App
        haClient={haClient}
        configLoader={configLoader}
        viewport={Dummy3DViewport}
      />,
    );

    expect(await screen.findByTestId("dummy-3d-viewport")).toBeInTheDocument();
    expect(screen.getByText("3D Viewport Active Floor: ground")).toBeInTheDocument();

    const floorNav = screen.getByRole("navigation", { name: "Floors" });
    const groundButton = within(floorNav).getByRole("button", { name: "Ground Floor" });
    const upperButton = within(floorNav).getByRole("button", { name: "Upper Floor" });

    // Sidebar -> custom viewport
    await user.click(upperButton);
    expect(screen.getByText("3D Viewport Active Floor: upper")).toBeInTheDocument();
    expect(upperButton).toHaveAttribute("aria-current", "page");

    // Custom viewport -> sidebar
    await user.click(screen.getByRole("button", { name: "3D Switch Ground" }));
    expect(screen.getByText("3D Viewport Active Floor: ground")).toBeInTheDocument();
    expect(groundButton).toHaveAttribute("aria-current", "page");
    expect(upperButton).not.toHaveAttribute("aria-current", "page");
  });

  it("manages a singleton native <dialog> ModalHost: opens entity A, replaces with entity B, and closes cleanly", async () => {
    const user = userEvent.setup();
    const configLoader = new DemoConfigLoader("/");
    const haClient = createDemoHaClient(configLoader);

    let triggerOpenControl: ((entityId: string) => void) | null = null;
    function ModalProbeViewport() {
      const openEntityControl = useDashboardStore((s) => s.openEntityControl);
      triggerOpenControl = openEntityControl;
      return (
        <div>
          <button
            type="button"
            onClick={() => openEntityControl("climate.demo_living_ac")}
          >
            Inspect Living AC
          </button>
        </div>
      );
    }

    render(
      <App
        haClient={haClient}
        configLoader={configLoader}
        viewport={ModalProbeViewport}
      />,
    );

    const openBtn = await screen.findByRole("button", { name: "Inspect Living AC" });
    await user.click(openBtn);

    const dialog = screen.getByRole("dialog");
    expect(dialog.tagName).toBe("DIALOG");
    expect(dialog).toHaveAttribute("open");
    expect(dialog).toHaveAttribute("closedby", "any");
    expect(dialog).not.toHaveAttribute("role");
    expect(dialog).not.toHaveAttribute("aria-modal");
    expect(document.querySelectorAll("dialog")).toHaveLength(1);

    const labelledById = dialog.getAttribute("aria-labelledby");
    expect(labelledById).toBeTruthy();
    const dialogHeading = within(dialog).getByRole("heading", { level: 1, name: "Living AC" });
    expect(dialogHeading).toHaveAttribute("id", labelledById);

    // Interact with entity A inside the modal and verify state + service call
    await user.click(within(dialog).getByRole("button", { name: "Cooler (-1°C)" }));
    expect(within(dialog).getByText(/21°C/)).toBeInTheDocument();
    expect(haClient.getServiceCalls()).toContainEqual({
      domain: "climate",
      service: "set_temperature",
      serviceData: { temperature: 21 },
      target: { entity_id: "climate.demo_living_ac" },
    });

    // Replace active modal entity A with entity B while open -> still only 1 dialog
    act(() => {
      triggerOpenControl?.("camera.demo_front_porch");
    });
    expect(
      await within(dialog).findByRole("heading", { level: 1, name: "Front Porch" }),
    ).toBeInTheDocument();
    expect(document.querySelectorAll("dialog")).toHaveLength(1);
    expect(
      within(dialog).getByRole("img", { name: /Front Porch snapshot/i }),
    ).toHaveAttribute("src", "/demo/camera-porch.svg");

    const closeBtn = within(dialog).getByRole("button", { name: "Close" });
    await user.click(closeBtn);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("restores focus to invoking control on modal close and handles Escape and backdrop dismiss", async () => {
    const user = userEvent.setup();
    const configLoader = new DemoConfigLoader("/");
    const haClient = createDemoHaClient(configLoader);

    render(<App haClient={haClient} configLoader={configLoader} />);

    await screen.findByRole("heading", { level: 1, name: "HA Enhance Demo" });
    const main = screen.getByRole("main");
    const acTrigger = within(main).getByRole("button", { name: /Living AC/i });
    await user.click(acTrigger);

    const dialog = screen.getByRole("dialog") as HTMLDialogElement;
    expect(dialog).toHaveAttribute("open");

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(acTrigger).toHaveFocus();

    // Re-open and test Safari backdrop click fallback
    const blindsTrigger = within(main).getByRole("button", { name: /Living Blinds/i });
    await user.click(blindsTrigger);
    const reopenedDialog = screen.getByRole("dialog") as HTMLDialogElement;
    vi.spyOn(reopenedDialog, "getBoundingClientRect").mockReturnValue({
      left: 100,
      top: 100,
      right: 500,
      bottom: 400,
      width: 400,
      height: 300,
      x: 100,
      y: 100,
      toJSON: () => ({}),
    });

    // Drag starting inside dialog and ending outside must NOT dismiss
    fireEvent.pointerDown(reopenedDialog, { clientX: 250, clientY: 200 });
    fireEvent.pointerUp(reopenedDialog, { clientX: 10, clientY: 10 });
    expect(screen.getByRole("dialog")).toHaveAttribute("open");

    // Press and release outside dialog bounds MUST dismiss and restore focus
    fireEvent.pointerDown(reopenedDialog, { clientX: 10, clientY: 10 });
    fireEvent.pointerUp(reopenedDialog, { clientX: 12, clientY: 12 });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(blindsTrigger).toHaveFocus();
  });

  it("shows 'No snapshot available' when camera capabilities have an empty snapshotUrl", async () => {
    const user = userEvent.setup();
    const configLoader = new DemoConfigLoader("/");
    const haClient = createDemoHaClient(configLoader);
    haClient.setCameraCapabilities("camera.demo_front_porch", {
      snapshotUrl: "",
      streamTypes: ["snapshot"],
    });

    render(<App haClient={haClient} configLoader={configLoader} />);

    await screen.findByRole("heading", { level: 1, name: "HA Enhance Demo" });
    const main = screen.getByRole("main");
    await user.click(within(main).getByRole("button", { name: /Front Porch/i }));

    const dialog = screen.getByRole("dialog");
    expect(await within(dialog).findByText("No snapshot available")).toBeInTheDocument();
    expect(within(dialog).queryByText(/Loading camera capabilities/i)).not.toBeInTheDocument();
  });

  it("displays an alert when dashboard config loading fails", async () => {
    const configLoader: ConfigLoader = {
      async loadConfig() {
        throw new Error("Config fetch failed");
      },
      resolveAssetUrl(rel) {
        return rel;
      },
    };
    const haClient = createDemoHaClient(new DemoConfigLoader("/"));

    render(<App haClient={haClient} configLoader={configLoader} />);

    expect(await screen.findByRole("alert")).toHaveTextContent("Config fetch failed");
  });

  it("flips light optimistically while keeping control clickable, updates connection badge, and rolls back with toast on service rejection", async () => {
    const user = userEvent.setup();
    const configLoader = new DemoConfigLoader("/");
    const haClient = createDemoHaClient(configLoader);
    haClient.setDeferredServiceCalls(true);

    render(<App haClient={haClient} configLoader={configLoader} />);

    expect(await screen.findByText("Connected")).toBeInTheDocument();

    haClient.simulateDisconnect();
    expect(await screen.findByText("Disconnected")).toBeInTheDocument();

    haClient.simulateReconnect();
    expect(await screen.findByText("Connected")).toBeInTheDocument();

    const main = screen.getByRole("main");
    const livingCeilingPin = within(main).getByRole("button", { name: /Living Ceiling/i });
    expect(livingCeilingPin).toHaveAttribute("aria-pressed", "true");

    await user.click(livingCeilingPin);

    expect(livingCeilingPin).not.toBeDisabled();
    expect(livingCeilingPin).toHaveAttribute("aria-busy", "true");
    expect(livingCeilingPin).toHaveAttribute("aria-pressed", "false");

    expect(haClient.getPendingServiceCalls()).toHaveLength(1);
    haClient.getPendingServiceCalls()[0]?.reject(new Error("Bridge unreachable"));

    expect(await screen.findByRole("alert")).toHaveTextContent("Bridge unreachable");
    expect(livingCeilingPin).not.toBeDisabled();
    expect(livingCeilingPin).toHaveAttribute("aria-busy", "false");
    expect(livingCeilingPin).toHaveAttribute("aria-pressed", "true");
  });

  it("renders camera snapshot first and falls back cleanly on MJPEG stream error in App", async () => {
    const user = userEvent.setup();
    const configLoader = new DemoConfigLoader("/");
    const haClient = createDemoHaClient(configLoader);
    haClient.setCameraCapabilities("camera.demo_front_porch", {
      snapshotUrl: "/demo/camera-porch.svg",
      streamTypes: ["mjpeg", "snapshot"],
      getStreamUrl: async (type) => (type === "mjpeg" ? "/demo/live-mjpeg" : ""),
    });

    render(<App haClient={haClient} configLoader={configLoader} />);

    await screen.findByRole("heading", { level: 1, name: "HA Enhance Demo" });
    const main = screen.getByRole("main");
    await user.click(within(main).getByRole("button", { name: /Front Porch/i }));

    const dialog = screen.getByRole("dialog");
    expect(
      await within(dialog).findByRole("img", { name: /Front Porch snapshot/i }),
    ).toHaveAttribute("src", "/demo/camera-porch.svg");

    const liveMjpeg = await within(dialog).findByRole("img", {
      name: /Front Porch live stream/i,
    });
    expect(liveMjpeg).toHaveAttribute("src", "/demo/live-mjpeg");

    fireEvent.error(liveMjpeg);
    expect(
      await within(dialog).findByText("Snapshot"),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("img", { name: /Front Porch snapshot/i }),
    ).toHaveAttribute("src", "/demo/camera-porch.svg");
  });
});
