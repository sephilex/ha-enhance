import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import indexHtmlRaw from "../../index.html?raw";
import { checkCssText } from "../../scripts/check-css-compat.mjs";
import App from "../App";
import type { ViewportSlotProps } from "../contracts";
import { DemoConfigLoader, createDemoHaClient } from "../demo/demoConfigLoader";
import { PORTRAIT_MEDIA_QUERY } from "../hooks/useLayoutMode";
import { DashboardProvider } from "../state/DashboardContext";
import { createDashboardStore } from "../state/createDashboardStore";
import { ResponsiveShell } from "./ResponsiveShell";

async function readFrontendText(relativeFromThisTest: string): Promise<string> {
  const fs = (await import(/* @vite-ignore */ ["node", "fs"].join(":"))) as {
    readFileSync(path: URL, encoding: "utf8"): string;
  };
  return fs.readFileSync(new URL(relativeFromThisTest, import.meta.url), "utf8");
}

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

interface MockMatchMediaOptions {
  initialPortrait: boolean;
  legacyListenerOnly?: boolean;
}

function installMatchMediaMock({ initialPortrait, legacyListenerOnly = false }: MockMatchMediaOptions) {
  let matches = initialPortrait;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();

  const mql = {
    media: PORTRAIT_MEDIA_QUERY,
    get matches() {
      return matches;
    },
    onchange: null,
    addEventListener: legacyListenerOnly
      ? undefined
      : vi.fn((type: string, listener: EventListenerOrEventListenerObject) => {
          if (type === "change" && typeof listener === "function") {
            listeners.add(listener as (event: MediaQueryListEvent) => void);
          }
        }),
    removeEventListener: legacyListenerOnly
      ? undefined
      : vi.fn((type: string, listener: EventListenerOrEventListenerObject) => {
          if (type === "change" && typeof listener === "function") {
            listeners.delete(listener as (event: MediaQueryListEvent) => void);
          }
        }),
    addListener: vi.fn((listener: (event: MediaQueryListEvent) => void) => {
      listeners.add(listener);
    }),
    removeListener: vi.fn((listener: (event: MediaQueryListEvent) => void) => {
      listeners.delete(listener);
    }),
    dispatchEvent: vi.fn(() => true),
  } as unknown as MediaQueryList;

  const originalMatchMedia = window.matchMedia;
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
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
    setPortrait(nextPortrait: boolean) {
      matches = nextPortrait;
      const event = { matches: nextPortrait, media: PORTRAIT_MEDIA_QUERY } as MediaQueryListEvent;
      for (const listener of listeners) {
        listener(event);
      }
    },
    restore() {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      });
    },
  };
}

describe("ResponsiveShell (#8)", () => {
  let restoreMatchMedia: (() => void) | null = null;

  afterEach(() => {
    restoreMatchMedia?.();
    restoreMatchMedia = null;
  });
  it("renders persistent landscape sidebar, overview summary, floor quick controls, and bidirectional Dummy3DViewport sync", async () => {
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

    const heading = await screen.findByRole("heading", { level: 1, name: "HA Enhance Demo" });
    const shell = heading.closest("[data-layout-mode]");
    expect(shell).toHaveAttribute("data-layout-mode", "landscape");

    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getAllByRole("navigation", { name: "Floors" })).toHaveLength(1);

    const sidebar = screen.getByRole("complementary");
    const main = screen.getByRole("main");
    expect(within(sidebar).getByText("Connected")).toBeInTheDocument();
    expect(within(sidebar).getByRole("heading", { name: "Overview" })).toBeInTheDocument();
    expect(within(sidebar).getByRole("heading", { name: "Ground Floor Devices" })).toBeInTheDocument();
    expect(within(main).getByText("3D Viewport Active Floor: ground")).toBeInTheDocument();

    // Sidebar -> Dummy3DViewport
    const floorNav = within(sidebar).getByRole("navigation", { name: "Floors" });
    const upperButton = within(floorNav).getByRole("button", { name: "Upper Floor" });
    await user.click(upperButton);

    expect(upperButton).toHaveAttribute("aria-current", "page");
    expect(within(main).getByText("3D Viewport Active Floor: upper")).toBeInTheDocument();
    expect(within(sidebar).getByRole("heading", { name: "Upper Floor Devices" })).toBeInTheDocument();

    // Dummy3DViewport -> Sidebar
    await user.click(within(main).getByRole("button", { name: "3D Switch Ground" }));
    const groundButton = within(floorNav).getByRole("button", { name: "Ground Floor" });
    expect(groundButton).toHaveAttribute("aria-current", "page");
    expect(within(main).getByText("3D Viewport Active Floor: ground")).toBeInTheDocument();
    expect(within(sidebar).getByRole("heading", { name: "Ground Floor Devices" })).toBeInTheDocument();
  });

  it("includes viewport-fit=cover in index.html for iOS/iPadOS safe areas", () => {
    expect(indexHtmlRaw).toMatch(
      /<meta[^>]+name=["']viewport["'][^>]+viewport-fit=cover[^>]*>/i,
    );
  });

  it("renders portrait top floor pills and collapsible bottom drawer with quick controls and HA service calls", async () => {
    const mediaMock = installMatchMediaMock({ initialPortrait: true });
    restoreMatchMedia = mediaMock.restore;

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

    const heading = await screen.findByRole("heading", { level: 1, name: "HA Enhance Demo" });
    expect(heading.closest("[data-layout-mode]")).toHaveAttribute("data-layout-mode", "portrait");

    // Portrait replaces persistent sidebar with compact top bar + bottom drawer
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getAllByRole("navigation", { name: "Floors" })).toHaveLength(1);
    expect(document.querySelectorAll("dialog")).toHaveLength(1);

    const topBar = screen.getByRole("banner");
    expect(within(topBar).getByText("Connected")).toBeInTheDocument();
    const pillNav = within(topBar).getByRole("navigation", { name: "Floors" });
    expect(within(pillNav).getByRole("button", { name: "Ground Floor" })).toHaveAttribute(
      "aria-current",
      "page",
    );

    const drawer = screen.getByRole("region", { name: "Quick controls drawer" });
    expect(within(drawer).getByText("Ground Floor")).toBeInTheDocument();
    expect(within(drawer).getByText("5 devices")).toBeInTheDocument();

    const toggleBtn = within(drawer).getByRole("button", { name: /quick controls/i });
    expect(toggleBtn).toHaveAttribute("aria-expanded", "false");
    const panelId = toggleBtn.getAttribute("aria-controls");
    expect(panelId).toBeTruthy();
    expect(document.getElementById(panelId!)).toBeInTheDocument();

    // Collapsed drawer keeps summary & floor quick control buttons hidden
    expect(screen.queryByRole("heading", { name: "Overview" })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /toggle Kitchen Island/i }),
    ).not.toBeInTheDocument();

    // Expand drawer -> reveals summary & device quick controls
    await user.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "true");
    expect(within(drawer).getByRole("heading", { name: "Overview" })).toBeInTheDocument();
    expect(
      within(drawer).getByRole("heading", { name: "Ground Floor Devices" }),
    ).toBeInTheDocument();

    const kitchenBtn = within(drawer).getByRole("button", { name: /toggle Kitchen Island/i });
    expect(kitchenBtn).toHaveAttribute("aria-pressed", "false");
    await user.click(kitchenBtn);
    expect(kitchenBtn).toHaveAttribute("aria-pressed", "true");
    expect(haClient.getServiceCalls()).toContainEqual({
      domain: "light",
      service: "toggle",
      target: { entity_id: "light.demo_kitchen_island" },
    });

    // Collapse drawer via toggle button
    await user.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("heading", { name: "Overview" })).not.toBeInTheDocument();
  });

  it("dismisses portrait bottom drawer on Escape and backdrop tap (respecting ModalHost dialog precedence) and restores focus", async () => {
    const mediaMock = installMatchMediaMock({ initialPortrait: true });
    restoreMatchMedia = mediaMock.restore;

    const user = userEvent.setup();
    const configLoader = new DemoConfigLoader("/");
    const haClient = createDemoHaClient(configLoader);

    render(<App haClient={haClient} configLoader={configLoader} />);

    await screen.findByRole("heading", { level: 1, name: "HA Enhance Demo" });
    const drawer = screen.getByRole("region", { name: "Quick controls drawer" });
    const toggleBtn = within(drawer).getByRole("button", { name: /quick controls/i });

    await user.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "true");

    // Opening ModalHost from inside drawer must keep singleton <dialog> and let Escape close modal first
    await user.click(within(drawer).getByRole("button", { name: /Control Living AC/i }));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("open");
    expect(document.querySelectorAll("dialog")).toHaveLength(1);

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(toggleBtn).toHaveAttribute("aria-expanded", "true");

    // Second Escape dismisses drawer and restores focus to drawer toggle button
    await user.keyboard("{Escape}");
    expect(toggleBtn).toHaveAttribute("aria-expanded", "false");
    expect(toggleBtn).toHaveFocus();

    // Backdrop tap dismisses drawer and restores focus to drawer toggle button
    await user.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "true");
    await user.click(screen.getByRole("button", { name: "Dismiss quick controls" }));
    expect(toggleBtn).toHaveAttribute("aria-expanded", "false");
    expect(toggleBtn).toHaveFocus();
  });

  it("synchronizes floor switching bidirectionally in portrait mode between top pills, Dummy3DViewport, and bottom drawer", async () => {
    const mediaMock = installMatchMediaMock({ initialPortrait: true });
    restoreMatchMedia = mediaMock.restore;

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

    await screen.findByTestId("dummy-3d-viewport");
    const topBar = screen.getByRole("banner");
    const pillNav = within(topBar).getByRole("navigation", { name: "Floors" });
    const main = screen.getByRole("main");
    const drawer = screen.getByRole("region", { name: "Quick controls drawer" });

    // Top pill -> Dummy3DViewport + Bottom drawer summary & expanded devices
    const upperPill = within(pillNav).getByRole("button", { name: "Upper Floor" });
    await user.click(upperPill);
    expect(upperPill).toHaveAttribute("aria-current", "page");
    expect(within(main).getByText("3D Viewport Active Floor: upper")).toBeInTheDocument();
    expect(within(drawer).getByText("Upper Floor")).toBeInTheDocument();
    expect(within(drawer).getByText("2 devices")).toBeInTheDocument();

    const toggleBtn = within(drawer).getByRole("button", { name: /quick controls/i });
    await user.click(toggleBtn);
    expect(
      within(drawer).getByRole("heading", { name: "Upper Floor Devices" }),
    ).toBeInTheDocument();
    expect(within(drawer).getByRole("button", { name: /toggle Studio Desk/i })).toBeInTheDocument();

    // Dummy3DViewport -> Top pill + Bottom drawer
    await user.click(within(main).getByRole("button", { name: "3D Switch Ground" }));
    expect(within(pillNav).getByRole("button", { name: "Ground Floor" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(within(drawer).getByText("Ground Floor")).toBeInTheDocument();
    expect(within(drawer).getByText("5 devices")).toBeInTheDocument();
    expect(
      within(drawer).getByRole("heading", { name: "Ground Floor Devices" }),
    ).toBeInTheDocument();
  });

  it("preserves active floor and entity state across dynamic landscape <-> portrait orientation switches and legacy addListener fallback", async () => {
    const mediaMock = installMatchMediaMock({
      initialPortrait: false,
      legacyListenerOnly: true,
    });
    restoreMatchMedia = mediaMock.restore;

    const user = userEvent.setup();
    const configLoader = new DemoConfigLoader("/");
    const haClient = createDemoHaClient(configLoader);

    const { unmount } = render(
      <App
        haClient={haClient}
        configLoader={configLoader}
        viewport={Dummy3DViewport}
      />,
    );

    const heading = await screen.findByRole("heading", { level: 1, name: "HA Enhance Demo" });
    expect(heading.closest("[data-layout-mode]")).toHaveAttribute("data-layout-mode", "landscape");

    // Select Upper Floor in landscape sidebar
    const sidebarNav = within(screen.getByRole("complementary")).getByRole("navigation", {
      name: "Floors",
    });
    await user.click(within(sidebarNav).getByRole("button", { name: "Upper Floor" }));
    expect(screen.getByText("3D Viewport Active Floor: upper")).toBeInTheDocument();

    // Rotate/resize to portrait -> active floor stays "upper" in top bar, 3D viewport, and bottom drawer
    act(() => {
      mediaMock.setPortrait(true);
    });

    expect(
      screen.getByRole("heading", { level: 1, name: "HA Enhance Demo" }).closest("[data-layout-mode]"),
    ).toHaveAttribute("data-layout-mode", "portrait");
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getAllByRole("navigation", { name: "Floors" })).toHaveLength(1);

    const topBar = screen.getByRole("banner");
    expect(
      within(topBar).getByRole("button", { name: "Upper Floor" }),
    ).toHaveAttribute("aria-current", "page");
    expect(screen.getByText("3D Viewport Active Floor: upper")).toBeInTheDocument();

    const drawer = screen.getByRole("region", { name: "Quick controls drawer" });
    expect(within(drawer).getByText("Upper Floor")).toBeInTheDocument();
    await user.click(within(drawer).getByRole("button", { name: /quick controls/i }));
    const studioToggle = within(drawer).getByRole("button", { name: /toggle Studio Desk/i });
    await user.click(studioToggle);
    expect(studioToggle).toHaveAttribute("aria-pressed", "true");

    // Rotate back to landscape -> active floor "upper" and Studio Desk "on" state stay in lockstep
    act(() => {
      mediaMock.setPortrait(false);
    });

    expect(
      screen.getByRole("heading", { level: 1, name: "HA Enhance Demo" }).closest("[data-layout-mode]"),
    ).toHaveAttribute("data-layout-mode", "landscape");
    const restoredSidebar = screen.getByRole("complementary");
    expect(
      within(restoredSidebar).getByRole("button", { name: "Upper Floor" }),
    ).toHaveAttribute("aria-current", "page");
    expect(
      within(restoredSidebar).getByRole("button", { name: /toggle Studio Desk/i }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("3D Viewport Active Floor: upper")).toBeInTheDocument();

    unmount();
  });

  it("renders extension slots (topBanner, headerActions, summarySlot, quickControlsSlot) in both landscape and portrait modes", async () => {
    const mediaMock = installMatchMediaMock({ initialPortrait: false });
    restoreMatchMedia = mediaMock.restore;

    const user = userEvent.setup();
    const configLoader = new DemoConfigLoader("/");
    const haClient = createDemoHaClient(configLoader);
    const store = createDashboardStore(haClient, configLoader);
    const cleanup = await store.getState().initialize();

    try {
      render(
        <DashboardProvider store={store} haClient={haClient}>
          <ResponsiveShell
            viewport={Dummy3DViewport}
            topBanner={<div role="note">System Banner</div>}
            headerActions={<button type="button">Diagnostics</button>}
            summarySlot={<div>Extra Summary Metric</div>}
            quickControlsSlot={<button type="button">All Off</button>}
          />
        </DashboardProvider>,
      );

      expect(screen.getByRole("note")).toHaveTextContent("System Banner");
      const sidebar = screen.getByRole("complementary");
      expect(within(sidebar).getByRole("button", { name: "Diagnostics" })).toBeInTheDocument();
      expect(within(sidebar).getByText("Extra Summary Metric")).toBeInTheDocument();
      expect(within(sidebar).getByRole("button", { name: "All Off" })).toBeInTheDocument();

      act(() => {
        mediaMock.setPortrait(true);
      });

      expect(screen.getByRole("note")).toHaveTextContent("System Banner");
      const topBar = screen.getByRole("banner");
      expect(within(topBar).getByRole("button", { name: "Diagnostics" })).toBeInTheDocument();

      const drawer = screen.getByRole("region", { name: "Quick controls drawer" });
      await user.click(within(drawer).getByRole("button", { name: /quick controls/i }));
      expect(within(drawer).getByText("Extra Summary Metric")).toBeInTheDocument();
      expect(within(drawer).getByRole("button", { name: "All Off" })).toBeInTheDocument();
    } finally {
      cleanup();
    }
  });

  it("enforces Safari 15.6 glassmorphism prefixes, safe-area insets, and scroll-padding across shell and overlay CSS", async () => {
    const [
      sidebarCssRaw,
      portraitTopBarCssRaw,
      portraitBottomDrawerCssRaw,
      responsiveShellCssRaw,
      mainCanvasSlotCssRaw,
      connectionBannerCssRaw,
      toastHostCssRaw,
      modalHostCssRaw,
      appCssRaw,
      globalCssRaw,
    ] = await Promise.all([
      readFrontendText("./Sidebar.module.css"),
      readFrontendText("./PortraitTopBar.module.css"),
      readFrontendText("./PortraitBottomDrawer.module.css"),
      readFrontendText("./ResponsiveShell.module.css"),
      readFrontendText("./MainCanvasSlot.module.css"),
      readFrontendText("./ConnectionBanner.module.css"),
      readFrontendText("./ToastHost.module.css"),
      readFrontendText("./ModalHost.module.css"),
      readFrontendText("../App.module.css"),
      readFrontendText("../styles/global.css"),
    ]);

    const cssFiles: Array<[string, string]> = [
      ["Sidebar.module.css", sidebarCssRaw],
      ["PortraitTopBar.module.css", portraitTopBarCssRaw],
      ["PortraitBottomDrawer.module.css", portraitBottomDrawerCssRaw],
      ["ResponsiveShell.module.css", responsiveShellCssRaw],
      ["MainCanvasSlot.module.css", mainCanvasSlotCssRaw],
      ["ConnectionBanner.module.css", connectionBannerCssRaw],
      ["ToastHost.module.css", toastHostCssRaw],
      ["ModalHost.module.css", modalHostCssRaw],
      ["App.module.css", appCssRaw],
      ["global.css", globalCssRaw],
    ];

    for (const [fileName, cssText] of cssFiles) {
      const result = checkCssText(cssText, fileName);
      expect(result, `${fileName} failed Safari 15.6 compat check`).toEqual({
        ok: true,
        issues: [],
      });
    }

    // Glassmorphism files must pair -webkit-backdrop-filter and backdrop-filter inside @supports
    for (const glassCss of [
      sidebarCssRaw,
      portraitTopBarCssRaw,
      portraitBottomDrawerCssRaw,
      connectionBannerCssRaw,
      modalHostCssRaw,
    ]) {
      expect(glassCss).toContain(
        "@supports ((-webkit-backdrop-filter: blur(1px)) or (backdrop-filter: blur(1px)))",
      );
      expect(glassCss).toContain("-webkit-backdrop-filter:");
      expect(glassCss).toContain("backdrop-filter:");
    }

    expect(modalHostCssRaw).toContain("-webkit-backdrop-filter: blur(8px)");
    expect(modalHostCssRaw).toContain("backdrop-filter: blur(8px)");

    // Safe-area insets
    expect(sidebarCssRaw).toContain("env(safe-area-inset-top, 0px)");
    expect(sidebarCssRaw).toContain("env(safe-area-inset-bottom, 0px)");
    expect(sidebarCssRaw).toContain("env(safe-area-inset-left, 0px)");

    expect(portraitTopBarCssRaw).toContain("env(safe-area-inset-top, 0px)");
    expect(portraitTopBarCssRaw).toContain("env(safe-area-inset-left, 0px)");
    expect(portraitTopBarCssRaw).toContain("env(safe-area-inset-right, 0px)");

    expect(portraitBottomDrawerCssRaw).toContain("env(safe-area-inset-bottom, 0px)");
    expect(portraitBottomDrawerCssRaw).toContain("env(safe-area-inset-left, 0px)");
    expect(portraitBottomDrawerCssRaw).toContain("env(safe-area-inset-right, 0px)");

    expect(connectionBannerCssRaw).toContain("env(safe-area-inset-top, 0px)");
    expect(toastHostCssRaw).toContain("env(safe-area-inset-bottom, 0px)");
    expect(toastHostCssRaw).toContain("env(safe-area-inset-right, 0px)");
    expect(toastHostCssRaw).toContain("env(safe-area-inset-left, 0px)");
    expect(modalHostCssRaw).toContain("env(safe-area-inset-bottom, 0px)");

    expect(globalCssRaw).toContain("scroll-padding-top:");
    expect(globalCssRaw).toContain("scroll-padding-bottom:");
    expect(globalCssRaw).toContain("env(safe-area-inset-top, 0px)");
    expect(globalCssRaw).toContain("env(safe-area-inset-bottom, 0px)");
  });
});
