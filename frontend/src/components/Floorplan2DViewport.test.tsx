import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { FakeHaClient } from "../adapters/fakeHaClient";
import type { ConfigLoader, HaEntityState } from "../contracts";
import type { DashboardConfig, FloorOverlay } from "../schema/dashboardConfig";
import { DashboardProvider } from "../state/DashboardContext";
import { createDashboardStore } from "../state/createDashboardStore";
import { Floorplan2DViewport } from "./Floorplan2DViewport";
import {
  computeOverlayOpacity,
  computeOverlayPlacement,
  resolveOverlayBlendMode,
} from "./floorplanOverlayGeometry";
import {
  DEFAULT_VIEWPORT_TRANSFORM,
  DOUBLE_TAP_DELAY_MS,
  DRAG_THRESHOLD_PX,
  MAX_ZOOM_SCALE,
  MIN_ZOOM_SCALE,
  clampPan,
  clampScale,
  computePanTransform,
  computePinchTransform,
  distanceBetween,
  midpointBetween,
} from "./viewportGestures";

function createViewportTestSetup(options?: {
  config?: DashboardConfig;
  initialStates?: Record<string, HaEntityState>;
}) {
  const defaultConfig: DashboardConfig = {
    schemaVersion: 1,
    dashboard: {
      title: "Viewport Test Dashboard",
      defaultFloorId: "hall",
    },
    floors: [
      {
        id: "hall",
        name: "Main Hall",
        order: 0,
        v2d: {
          baseImage: "demo/ground-floor.svg",
          sourceWidth: 2000,
          sourceHeight: 1250,
          overlays: [
            {
              id: "overlay-hall-lamp",
              entityId: "light.test_hall_lamp",
              image: "demo/overlay-living-ceiling.8ef629a8e3.webp",
              cropX: 250,
              cropY: 125,
              width: 500,
              height: 250,
              sourceWidth: 2000,
              sourceHeight: 1250,
            },
            {
              id: "overlay-hall-sconce",
              entityId: "light.test_hall_sconce",
              image: "demo/overlay-kitchen-island.3f63aaecad.webp",
              cropX: 1200,
              cropY: 500,
              width: 400,
              height: 500,
              sourceWidth: 2000,
              sourceHeight: 1250,
              blendMode: "lighten",
            },
          ],
        },
      },
      {
        id: "loft",
        name: "Upper Loft",
        order: 1,
        v2d: {
          baseImage: "demo/upper-floor.svg",
          sourceWidth: 1600,
          sourceHeight: 1000,
          overlays: [
            {
              id: "overlay-loft-desk",
              entityId: "light.test_loft_desk",
              image: "demo/overlay-studio-desk.5fcd939e79.webp",
              cropX: 160,
              cropY: 200,
              width: 400,
              height: 300,
              sourceWidth: 1600,
              sourceHeight: 1000,
              blendMode: "plus-lighter",
            },
          ],
        },
      },
    ],
    entities: [
      {
        id: "pin-hall-lamp",
        entityId: "light.test_hall_lamp",
        floorId: "hall",
        kind: "light",
        label: "Hall Lamp",
        quickControl: true,
        views: { v2d: { x: 0.25, y: 0.2 } },
      },
      {
        id: "pin-hall-sconce",
        entityId: "light.test_hall_sconce",
        floorId: "hall",
        kind: "light",
        label: "Hall Sconce",
        quickControl: true,
        views: { v2d: { x: 0.7, y: 0.55 } },
      },
      {
        id: "pin-loft-desk",
        entityId: "light.test_loft_desk",
        floorId: "loft",
        kind: "light",
        label: "Loft Desk",
        quickControl: true,
        views: { v2d: { x: 0.35, y: 0.45 } },
      },
    ],
  };

  const config = options?.config ?? defaultConfig;
  const initialStates: Record<string, HaEntityState> = options?.initialStates ?? {
    "light.test_hall_lamp": {
      entity_id: "light.test_hall_lamp",
      state: "on",
      attributes: { friendly_name: "Hall Lamp", brightness: 255 },
    },
    "light.test_hall_sconce": {
      entity_id: "light.test_hall_sconce",
      state: "off",
      attributes: { friendly_name: "Hall Sconce", brightness: 0 },
    },
    "light.test_loft_desk": {
      entity_id: "light.test_loft_desk",
      state: "on",
      attributes: { friendly_name: "Loft Desk", brightness: 128 },
    },
  };

  const configLoader: ConfigLoader = {
    async loadConfig() {
      return config;
    },
    resolveAssetUrl(relativePath: string) {
      return `/${relativePath.replace(/^\/+/, "")}`;
    },
  };

  const haClient = new FakeHaClient(initialStates, {
    initialStatus: "disconnected",
    autoApply: true,
  });

  return { config, configLoader, haClient };
}

describe("Floorplan2DViewport — Cropped overlays & lazy floor unmounting (#6)", () => {
  it("aligns cropped overlays with exact percentage geometry, isolated blend container, and lazy image attributes", async () => {
    expect(
      computeOverlayPlacement(
        {
          id: "ov-fallback",
          entityId: "light.test_hall_lamp",
          image: "demo/overlay.webp",
          cropX: 300,
          cropY: 150,
          width: 600,
          height: 300,
          sourceWidth: 0,
          sourceHeight: -1,
        } as FloorOverlay,
        { sourceWidth: 1500, sourceHeight: 1000 },
      ),
    ).toEqual({
      left: "20%",
      top: "15%",
      width: "40%",
      height: "30%",
    });

    const { configLoader, haClient } = createViewportTestSetup();
    render(<App haClient={haClient} configLoader={configLoader} />);

    const baseImg = (await screen.findByRole("img", {
      name: "Main Hall floorplan",
    })) as HTMLImageElement;
    const main = screen.getByRole("main");

    expect(baseImg).toHaveAttribute("loading", "lazy");
    expect(baseImg).toHaveAttribute("decoding", "async");
    expect(baseImg.draggable).toBe(false);

    const activeOverlay = main.querySelector(
      'img[data-overlay-entity="light.test_hall_lamp"]',
    ) as HTMLImageElement | null;
    expect(activeOverlay).not.toBeNull();
    expect(activeOverlay).toHaveAttribute("loading", "lazy");
    expect(activeOverlay).toHaveAttribute("decoding", "async");
    expect(activeOverlay).toHaveAttribute("alt", "");
    expect(activeOverlay).toHaveAttribute("aria-hidden", "true");
    expect(activeOverlay?.draggable).toBe(false);
    expect(activeOverlay?.style.left).toBe("12.5%");
    expect(activeOverlay?.style.top).toBe("10%");
    expect(activeOverlay?.style.width).toBe("25%");
    expect(activeOverlay?.style.height).toBe("20%");

    // Base image and active overlays share an isolated layer; entity pin controls live outside it.
    const blendParent = activeOverlay?.parentElement;
    expect(blendParent).toBe(baseImg.parentElement);
    expect(blendParent).not.toBeNull();
    expect(blendParent).toHaveClass("compositeLayer");
    expect(getComputedStyle(blendParent as HTMLElement).isolation).toBe("isolate");

    const hallLampPin = within(main).getByRole("button", { name: /Hall Lamp/i });
    expect(blendParent?.contains(hallLampPin)).toBe(false);

    // Stage frame preserves exact aspectRatio for the active floor
    const stageFrame = blendParent?.closest('[data-testid="floorplan-stage"]') ?? blendParent?.parentElement;
    expect((stageFrame as HTMLElement | null)?.style.aspectRatio).toBe("2000 / 1250");
  });

  it("applies default screen blend mode and preserves lighten, plus-lighter, and normal blend modes", async () => {
    expect(
      resolveOverlayBlendMode({
        id: "ov-default",
        entityId: "light.test_default",
        image: "demo/a.webp",
        cropX: 0,
        cropY: 0,
        width: 100,
        height: 100,
        sourceWidth: 1000,
        sourceHeight: 1000,
      }),
    ).toBe("screen");

    const blendConfig: DashboardConfig = {
      schemaVersion: 1,
      dashboard: { title: "Blend Test", defaultFloorId: "blend-floor" },
      floors: [
        {
          id: "blend-floor",
          name: "Blend Floor",
          order: 0,
          v2d: {
            baseImage: "demo/ground-floor.svg",
            sourceWidth: 1600,
            sourceHeight: 1000,
            overlays: [
              {
                id: "ov-screen",
                entityId: "light.test_screen",
                image: "demo/a.webp",
                cropX: 0,
                cropY: 0,
                width: 400,
                height: 250,
                sourceWidth: 1600,
                sourceHeight: 1000,
              },
              {
                id: "ov-lighten",
                entityId: "light.test_lighten",
                image: "demo/b.webp",
                cropX: 400,
                cropY: 0,
                width: 400,
                height: 250,
                sourceWidth: 1600,
                sourceHeight: 1000,
                blendMode: "lighten",
              },
              {
                id: "ov-plus",
                entityId: "light.test_plus",
                image: "demo/c.webp",
                cropX: 800,
                cropY: 0,
                width: 400,
                height: 250,
                sourceWidth: 1600,
                sourceHeight: 1000,
                blendMode: "plus-lighter",
              },
              {
                id: "ov-normal",
                entityId: "light.test_normal",
                image: "demo/d.webp",
                cropX: 1200,
                cropY: 0,
                width: 400,
                height: 250,
                sourceWidth: 1600,
                sourceHeight: 1000,
                blendMode: "normal",
              },
            ],
          },
        },
      ],
      entities: [
        {
          id: "e-screen",
          entityId: "light.test_screen",
          floorId: "blend-floor",
          kind: "light",
          label: "Screen Light",
        },
        {
          id: "e-lighten",
          entityId: "light.test_lighten",
          floorId: "blend-floor",
          kind: "light",
          label: "Lighten Light",
        },
        {
          id: "e-plus",
          entityId: "light.test_plus",
          floorId: "blend-floor",
          kind: "light",
          label: "Plus Light",
        },
        {
          id: "e-normal",
          entityId: "light.test_normal",
          floorId: "blend-floor",
          kind: "light",
          label: "Normal Light",
        },
      ],
    };

    const { configLoader, haClient } = createViewportTestSetup({
      config: blendConfig,
      initialStates: {
        "light.test_screen": { entity_id: "light.test_screen", state: "on", attributes: {} },
        "light.test_lighten": { entity_id: "light.test_lighten", state: "on", attributes: {} },
        "light.test_plus": { entity_id: "light.test_plus", state: "on", attributes: {} },
        "light.test_normal": { entity_id: "light.test_normal", state: "on", attributes: {} },
      },
    });

    render(<App haClient={haClient} configLoader={configLoader} />);
    await screen.findByRole("img", { name: "Blend Floor floorplan" });
    const main = screen.getByRole("main");

    const screenOverlay = main.querySelector('[data-overlay-entity="light.test_screen"]') as HTMLElement;
    const lightenOverlay = main.querySelector('[data-overlay-entity="light.test_lighten"]') as HTMLElement;
    const plusOverlay = main.querySelector('[data-overlay-entity="light.test_plus"]') as HTMLElement;
    const normalOverlay = main.querySelector('[data-overlay-entity="light.test_normal"]') as HTMLElement;

    expect(screenOverlay).toHaveAttribute("data-blend-mode", "screen");
    expect(screenOverlay.style.mixBlendMode).toBe("screen");

    expect(lightenOverlay).toHaveAttribute("data-blend-mode", "lighten");
    expect(lightenOverlay.style.mixBlendMode).toBe("lighten");

    expect(plusOverlay).toHaveAttribute("data-blend-mode", "plus-lighter");
    expect(plusOverlay.style.mixBlendMode).toBe("plus-lighter");

    expect(normalOverlay).toHaveAttribute("data-blend-mode", "normal");
    expect(normalOverlay.style.mixBlendMode).toBe("normal");
  });

  it("drives overlay opacity from brightness (255->1, 128->0.502, omitted->1) and unmounts off overlays", async () => {
    expect(computeOverlayOpacity(undefined)).toBe(0);
    expect(
      computeOverlayOpacity({ entity_id: "light.test_a", state: "off", attributes: { brightness: 255 } }),
    ).toBe(0);
    expect(
      computeOverlayOpacity({ entity_id: "light.test_a", state: "on", attributes: { brightness: 255 } }),
    ).toBe(1);
    expect(
      computeOverlayOpacity({ entity_id: "light.test_a", state: "on", attributes: { brightness: 128 } }),
    ).toBe(0.502);
    expect(
      computeOverlayOpacity({ entity_id: "light.test_a", state: "on", attributes: {} }),
    ).toBe(1);
    expect(
      computeOverlayOpacity({ entity_id: "light.test_a", state: "on", attributes: { brightness: 0 } }),
    ).toBe(0);
    expect(
      computeOverlayOpacity({ entity_id: "light.test_a", state: "on", attributes: { brightness: Number.NaN } }),
    ).toBe(1);
    expect(
      computeOverlayOpacity({ entity_id: "light.test_a", state: "on", attributes: { brightness: 400 } }),
    ).toBe(1);
    expect(
      computeOverlayOpacity({ entity_id: "light.test_a", state: "on", attributes: { brightness: -20 } }),
    ).toBe(0);

    const opacityConfig: DashboardConfig = {
      schemaVersion: 1,
      dashboard: { title: "Opacity Test", defaultFloorId: "opacity-floor" },
      floors: [
        {
          id: "opacity-floor",
          name: "Opacity Floor",
          order: 0,
          v2d: {
            baseImage: "demo/ground-floor.svg",
            sourceWidth: 1600,
            sourceHeight: 1000,
            overlays: [
              {
                id: "ov-full",
                entityId: "light.test_full",
                image: "demo/a.webp",
                cropX: 0,
                cropY: 0,
                width: 300,
                height: 300,
                sourceWidth: 1600,
                sourceHeight: 1000,
              },
              {
                id: "ov-dim",
                entityId: "light.test_dim",
                image: "demo/b.webp",
                cropX: 300,
                cropY: 0,
                width: 300,
                height: 300,
                sourceWidth: 1600,
                sourceHeight: 1000,
              },
              {
                id: "ov-no-brightness",
                entityId: "light.test_no_brightness",
                image: "demo/c.webp",
                cropX: 600,
                cropY: 0,
                width: 300,
                height: 300,
                sourceWidth: 1600,
                sourceHeight: 1000,
              },
              {
                id: "ov-off",
                entityId: "light.test_off",
                image: "demo/d.webp",
                cropX: 900,
                cropY: 0,
                width: 300,
                height: 300,
                sourceWidth: 1600,
                sourceHeight: 1000,
              },
            ],
          },
        },
      ],
      entities: [
        { id: "e-full", entityId: "light.test_full", floorId: "opacity-floor", kind: "light", label: "Full" },
        { id: "e-dim", entityId: "light.test_dim", floorId: "opacity-floor", kind: "light", label: "Dim" },
        {
          id: "e-nob",
          entityId: "light.test_no_brightness",
          floorId: "opacity-floor",
          kind: "light",
          label: "No Brightness",
        },
        { id: "e-off", entityId: "light.test_off", floorId: "opacity-floor", kind: "light", label: "Off" },
      ],
    };

    const { configLoader, haClient } = createViewportTestSetup({
      config: opacityConfig,
      initialStates: {
        "light.test_full": { entity_id: "light.test_full", state: "on", attributes: { brightness: 255 } },
        "light.test_dim": { entity_id: "light.test_dim", state: "on", attributes: { brightness: 128 } },
        "light.test_no_brightness": { entity_id: "light.test_no_brightness", state: "on", attributes: {} },
        "light.test_off": { entity_id: "light.test_off", state: "off", attributes: { brightness: 0 } },
      },
    });

    render(<App haClient={haClient} configLoader={configLoader} />);
    await screen.findByRole("img", { name: "Opacity Floor floorplan" });
    const main = screen.getByRole("main");

    const fullOverlay = main.querySelector('[data-overlay-entity="light.test_full"]') as HTMLElement;
    const dimOverlay = main.querySelector('[data-overlay-entity="light.test_dim"]') as HTMLElement;
    const noBrightnessOverlay = main.querySelector(
      '[data-overlay-entity="light.test_no_brightness"]',
    ) as HTMLElement;

    expect(fullOverlay.style.opacity).toBe("1");
    expect(dimOverlay.style.opacity).toBe("0.502");
    expect(noBrightnessOverlay.style.opacity).toBe("1");
    expect(main.querySelector('[data-overlay-entity="light.test_off"]')).toBeNull();

    // Update brightness dynamically and then turn light off to confirm DOM unmount
    act(() => {
      haClient.setEntityState("light.test_full", {
        entity_id: "light.test_full",
        state: "on",
        attributes: { brightness: 128 },
      });
    });
    expect(fullOverlay.style.opacity).toBe("0.502");

    act(() => {
      haClient.setEntityState("light.test_full", {
        entity_id: "light.test_full",
        state: "off",
        attributes: { brightness: 0 },
      });
    });
    expect(fullOverlay.isConnected).toBe(false);
    expect(main.querySelector('[data-overlay-entity="light.test_full"]')).toBeNull();
  });

  it("unmounts previous floor base and overlay <img> DOM nodes upon floor switch even with identical overlay ids", async () => {
    const user = userEvent.setup();
    const sharedIdConfig: DashboardConfig = {
      schemaVersion: 1,
      dashboard: { title: "Unmount Test", defaultFloorId: "floor-a" },
      floors: [
        {
          id: "floor-a",
          name: "First Level",
          order: 0,
          v2d: {
            baseImage: "demo/ground-floor.svg",
            sourceWidth: 1600,
            sourceHeight: 1000,
            overlays: [
              {
                id: "shared-overlay",
                entityId: "light.test_first_lamp",
                image: "demo/a.webp",
                cropX: 100,
                cropY: 100,
                width: 400,
                height: 300,
                sourceWidth: 1600,
                sourceHeight: 1000,
              },
            ],
          },
        },
        {
          id: "floor-b",
          name: "Second Level",
          order: 1,
          v2d: {
            baseImage: "demo/upper-floor.svg",
            sourceWidth: 1920,
            sourceHeight: 1080,
            overlays: [
              {
                id: "shared-overlay",
                entityId: "light.test_second_lamp",
                image: "demo/b.webp",
                cropX: 384,
                cropY: 216,
                width: 480,
                height: 270,
                sourceWidth: 1920,
                sourceHeight: 1080,
              },
            ],
          },
        },
      ],
      entities: [
        {
          id: "pin-first",
          entityId: "light.test_first_lamp",
          floorId: "floor-a",
          kind: "light",
          label: "First Lamp",
        },
        {
          id: "pin-second",
          entityId: "light.test_second_lamp",
          floorId: "floor-b",
          kind: "light",
          label: "Second Lamp",
        },
      ],
    };

    const { configLoader, haClient } = createViewportTestSetup({
      config: sharedIdConfig,
      initialStates: {
        "light.test_first_lamp": {
          entity_id: "light.test_first_lamp",
          state: "on",
          attributes: { brightness: 255 },
        },
        "light.test_second_lamp": {
          entity_id: "light.test_second_lamp",
          state: "on",
          attributes: { brightness: 200 },
        },
      },
    });

    render(<App haClient={haClient} configLoader={configLoader} />);

    const prevBaseImg = (await screen.findByRole("img", {
      name: "First Level floorplan",
    })) as HTMLImageElement;
    const main = screen.getByRole("main");
    const prevOverlayImg = main.querySelector(
      'img[data-overlay-entity="light.test_first_lamp"]',
    ) as HTMLImageElement;
    expect(prevBaseImg.isConnected).toBe(true);
    expect(prevOverlayImg.isConnected).toBe(true);

    const floorNav = screen.getByRole("navigation", { name: "Floors" });
    await user.click(within(floorNav).getByRole("button", { name: "Second Level" }));

    const nextBaseImg = within(main).getByRole("img", {
      name: "Second Level floorplan",
    }) as HTMLImageElement;
    const nextOverlayImg = main.querySelector(
      'img[data-overlay-entity="light.test_second_lamp"]',
    ) as HTMLImageElement;

    expect(prevBaseImg.isConnected).toBe(false);
    expect(prevOverlayImg.isConnected).toBe(false);
    expect(nextBaseImg).not.toBe(prevBaseImg);
    expect(nextOverlayImg).not.toBe(prevOverlayImg);
    expect(nextBaseImg.isConnected).toBe(true);
    expect(nextOverlayImg.isConnected).toBe(true);
    expect(nextBaseImg).toHaveAttribute("loading", "lazy");
    expect(nextOverlayImg).toHaveAttribute("loading", "lazy");
    expect(main.querySelector('[data-overlay-entity="light.test_first_lamp"]')).toBeNull();
    expect(screen.getByTestId("floorplan-stage").style.aspectRatio).toBe("1920 / 1080");
  });
});

describe("Floorplan2DViewport — Local pinch-zoom, bounded pan & tap disambiguation (#9)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  it("computes clamped scale, bounded pan, and focal-preserving pinch geometry", () => {
    expect(MIN_ZOOM_SCALE).toBe(1);
    expect(MAX_ZOOM_SCALE).toBe(3.5);
    expect(DRAG_THRESHOLD_PX).toBe(8);
    expect(DOUBLE_TAP_DELAY_MS).toBe(300);
    expect(DEFAULT_VIEWPORT_TRANSFORM).toEqual({ scale: 1, x: 0, y: 0 });

    expect(clampScale(0.4)).toBe(1);
    expect(clampScale(5)).toBe(3.5);
    expect(clampScale(Number.NaN)).toBe(1);

    expect(clampPan(-50, -50, 1, 800, 500)).toEqual({ x: 0, y: 0 });
    expect(clampPan(40, 20, 2, 800, 500)).toEqual({ x: 0, y: 0 });
    expect(clampPan(-950, -700, 2, 800, 500)).toEqual({ x: -800, y: -500 });

    expect(distanceBetween({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(5);
    expect(midpointBetween({ x: 100, y: 200 }, { x: 300, y: 400 })).toEqual({ x: 200, y: 300 });

    const pinched = computePinchTransform({
      transform: { scale: 1, x: 0, y: 0 },
      prevDistance: 100,
      nextDistance: 200,
      prevMidpoint: { x: 400, y: 250 },
      nextMidpoint: { x: 400, y: 250 },
      stageRect: { left: 0, top: 0, width: 800, height: 500 },
    });
    expect(pinched).toEqual({ scale: 2, x: -400, y: -250 });

    const panned = computePanTransform({
      transform: pinched,
      deltaX: -600,
      deltaY: 400,
      boundsWidth: 800,
      boundsHeight: 500,
    });
    expect(panned).toEqual({ scale: 2, x: -800, y: 0 });
  });

  it("supports zoom controls, resets transform on floor switch, and keeps zoom/pan state out of Zustand store", async () => {
    const user = userEvent.setup();
    const { configLoader, haClient } = createViewportTestSetup();
    const store = createDashboardStore(haClient, configLoader);
    await store.getState().initialize();

    function ConnectedViewportHost() {
      return (
        <DashboardProvider store={store} haClient={haClient}>
          <Floorplan2DViewport
            activeFloorId={store.getState().activeFloorId}
            onSelectFloor={(id) => store.getState().setActiveFloor(id)}
          />
        </DashboardProvider>
      );
    }

    const { rerender } = render(<ConnectedViewportHost />);

    const transformLayer = screen.getByTestId("floorplan-transform-layer");
    expect(transformLayer).toHaveAttribute("data-zoom-scale", "1");
    expect(transformLayer).toHaveAttribute("data-pan-x", "0");
    expect(transformLayer).toHaveAttribute("data-pan-y", "0");
    expect(transformLayer.style.transformOrigin).toMatch(/^0(?:px)? 0(?:px)?$/);
    expect(transformLayer.style.transform).toMatch(/^translate3d\(0px, 0px, 0(?:px)?\) scale\(1\)$/);

    // Base image, overlay, and entity pins all reside inside the transform wrapper
    const baseImg = screen.getByRole("img", { name: "Main Hall floorplan" });
    const hallLampPin = screen.getByRole("button", { name: /Hall Lamp/i });
    expect(transformLayer.contains(baseImg)).toBe(true);
    expect(transformLayer.contains(hallLampPin)).toBe(true);

    const zoomInBtn = screen.getByRole("button", { name: "Zoom in" });
    const zoomOutBtn = screen.getByRole("button", { name: "Zoom out" });
    const resetBtn = screen.getByRole("button", { name: "Reset view" });
    expect(resetBtn).toBeDisabled();

    await user.click(zoomInBtn);
    const zoomedScale = Number(transformLayer.getAttribute("data-zoom-scale"));
    expect(zoomedScale).toBeGreaterThan(1);
    expect(resetBtn).toBeEnabled();

    // Zoom in repeatedly clamps at MAX_ZOOM_SCALE (3.5)
    for (let i = 0; i < 8; i += 1) {
      await user.click(zoomInBtn);
    }
    expect(Number(transformLayer.getAttribute("data-zoom-scale"))).toBe(3.5);

    // Zoom out decreases scale back down
    await user.click(zoomOutBtn);
    expect(Number(transformLayer.getAttribute("data-zoom-scale"))).toBeLessThan(3.5);

    // Reset button returns to default (1, 0, 0)
    await user.click(resetBtn);
    expect(transformLayer).toHaveAttribute("data-zoom-scale", "1");
    expect(transformLayer).toHaveAttribute("data-pan-x", "0");
    expect(transformLayer).toHaveAttribute("data-pan-y", "0");
    expect(resetBtn).toBeDisabled();

    // Zoom in again, then switch floor -> transform resets to (1, 0, 0)
    await user.click(zoomInBtn);
    expect(Number(transformLayer.getAttribute("data-zoom-scale"))).toBeGreaterThan(1);

    act(() => {
      store.getState().setActiveFloor("loft");
    });
    rerender(
      <DashboardProvider store={store} haClient={haClient}>
        <Floorplan2DViewport
          activeFloorId="loft"
          onSelectFloor={(id) => store.getState().setActiveFloor(id)}
        />
      </DashboardProvider>,
    );

    const resetLayer = screen.getByTestId("floorplan-transform-layer");
    expect(resetLayer).toHaveAttribute("data-zoom-scale", "1");
    expect(resetLayer).toHaveAttribute("data-pan-x", "0");
    expect(resetLayer).toHaveAttribute("data-pan-y", "0");

    // Verify Zustand store remains strictly free of zoom/pan fields
    const storeKeys = Object.keys(store.getState());
    for (const forbidden of ["zoom", "scale", "panX", "panY", "transform"]) {
      expect(storeKeys).not.toContain(forbidden);
    }
  });

  it("pinch-zooms around midpoint clamped to [1, 3.5], prevents Safari gesturestart, and suppresses pin click after pinch", async () => {
    const { configLoader, haClient } = createViewportTestSetup();
    render(<App haClient={haClient} configLoader={configLoader} />);

    await screen.findByRole("img", { name: "Main Hall floorplan" });
    const main = screen.getByRole("main");
    const stage = within(main).getByTestId("floorplan-stage");
    const transformLayer = within(main).getByTestId("floorplan-transform-layer");
    const hallLampPin = within(main).getByRole("button", { name: /Hall Lamp/i });

    expect(stage).toHaveClass("stageFrame");

    vi.spyOn(stage, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      right: 1000,
      bottom: 625,
      width: 1000,
      height: 625,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    const gestureStartEvent = new Event("gesturestart", { bubbles: true, cancelable: true });
    stage.dispatchEvent(gestureStartEvent);
    expect(gestureStartEvent.defaultPrevented).toBe(true);

    // Two-finger pinch out from distance 200 to 400 -> scale 2
    fireEvent.pointerDown(stage, { pointerId: 1, clientX: 400, clientY: 300, pointerType: "touch" });
    fireEvent.pointerDown(stage, { pointerId: 2, clientX: 600, clientY: 300, pointerType: "touch" });
    fireEvent.pointerMove(window, { pointerId: 2, clientX: 800, clientY: 300, pointerType: "touch" });

    expect(Number(transformLayer.getAttribute("data-zoom-scale"))).toBe(2);
    expect(Number(transformLayer.getAttribute("data-pan-x"))).toBe(-400);
    expect(Number(transformLayer.getAttribute("data-pan-y"))).toBe(-300);

    // Overshoot pinch out -> clamped to MAX_ZOOM_SCALE (3.5) and Zoom in disabled at limit
    fireEvent.pointerMove(window, { pointerId: 2, clientX: 1800, clientY: 300, pointerType: "touch" });
    expect(Number(transformLayer.getAttribute("data-zoom-scale"))).toBe(3.5);
    expect(within(main).getByRole("button", { name: "Zoom in" })).toBeDisabled();

    // Pinch back in below 1x -> clamped to MIN_ZOOM_SCALE (1) and pan (0, 0)
    fireEvent.pointerMove(window, { pointerId: 2, clientX: 420, clientY: 300, pointerType: "touch" });
    expect(Number(transformLayer.getAttribute("data-zoom-scale"))).toBe(1);
    expect(Number(transformLayer.getAttribute("data-pan-x"))).toBe(0);
    expect(Number(transformLayer.getAttribute("data-pan-y"))).toBe(0);

    fireEvent.pointerUp(window, { pointerId: 1, clientX: 400, clientY: 300, pointerType: "touch" });
    fireEvent.pointerUp(window, { pointerId: 2, clientX: 420, clientY: 300, pointerType: "touch" });

    // Pinch starting over a device pin suppresses synthetic click on release
    haClient.clearServiceCalls();
    fireEvent.pointerDown(hallLampPin, {
      pointerId: 11,
      clientX: 240,
      clientY: 220,
      pointerType: "touch",
    });
    fireEvent.pointerDown(hallLampPin, {
      pointerId: 12,
      clientX: 340,
      clientY: 220,
      pointerType: "touch",
    });
    fireEvent.pointerMove(window, {
      pointerId: 12,
      clientX: 440,
      clientY: 220,
      pointerType: "touch",
    });
    fireEvent.pointerUp(window, {
      pointerId: 11,
      clientX: 240,
      clientY: 220,
      pointerType: "touch",
    });
    fireEvent.pointerUp(window, {
      pointerId: 12,
      clientX: 440,
      clientY: 220,
      pointerType: "touch",
    });
    fireEvent.click(hallLampPin);

    expect(Number(transformLayer.getAttribute("data-zoom-scale"))).toBe(2);
    expect(haClient.getServiceCalls()).toEqual([]);
  });

  it("pans bounded within stage dimensions, suppresses drag clicks over pins, and clears stale suppression on fresh pointerdown", async () => {
    const user = userEvent.setup();
    const { configLoader, haClient } = createViewportTestSetup();
    render(<App haClient={haClient} configLoader={configLoader} />);

    await screen.findByRole("img", { name: "Main Hall floorplan" });
    const main = screen.getByRole("main");
    const stage = within(main).getByTestId("floorplan-stage");
    const transformLayer = within(main).getByTestId("floorplan-transform-layer");
    const hallLampPin = within(main).getByRole("button", { name: /Hall Lamp/i });

    vi.spyOn(stage, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      right: 1000,
      bottom: 625,
      width: 1000,
      height: 625,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    // At scale === 1, dragging > 8px starting on a pin suppresses click and does not pan
    fireEvent.pointerDown(hallLampPin, {
      pointerId: 1,
      clientX: 250,
      clientY: 200,
      pointerType: "touch",
    });
    fireEvent.pointerMove(window, {
      pointerId: 1,
      clientX: 270,
      clientY: 200,
      pointerType: "touch",
    });
    fireEvent.pointerUp(window, {
      pointerId: 1,
      clientX: 270,
      clientY: 200,
      pointerType: "touch",
    });
    fireEvent.click(hallLampPin);

    expect(haClient.getServiceCalls()).toEqual([]);
    expect(Number(transformLayer.getAttribute("data-pan-x"))).toBe(0);
    expect(Number(transformLayer.getAttribute("data-pan-y"))).toBe(0);

    // Drag without synthetic click following pointerup -> next fresh tap still toggles cleanly
    fireEvent.pointerDown(hallLampPin, {
      pointerId: 2,
      clientX: 250,
      clientY: 200,
      pointerType: "touch",
    });
    fireEvent.pointerMove(window, {
      pointerId: 2,
      clientX: 280,
      clientY: 200,
      pointerType: "touch",
    });
    fireEvent.pointerUp(window, {
      pointerId: 2,
      clientX: 280,
      clientY: 200,
      pointerType: "touch",
    });

    // Fresh stationary tap (pointerdown -> pointerup -> click) MUST NOT be eaten by stale flag
    fireEvent.pointerDown(hallLampPin, {
      pointerId: 3,
      clientX: 250,
      clientY: 200,
      pointerType: "touch",
    });
    fireEvent.pointerMove(window, {
      pointerId: 3,
      clientX: 253,
      clientY: 202,
      pointerType: "touch",
    });
    fireEvent.pointerUp(window, {
      pointerId: 3,
      clientX: 253,
      clientY: 202,
      pointerType: "touch",
    });
    fireEvent.click(hallLampPin);

    expect(haClient.getServiceCalls()).toHaveLength(1);
    haClient.clearServiceCalls();

    // Non-primary mouse button is ignored
    fireEvent.pointerDown(hallLampPin, {
      pointerId: 4,
      clientX: 250,
      clientY: 200,
      pointerType: "mouse",
      button: 2,
    });
    fireEvent.pointerMove(window, {
      pointerId: 4,
      clientX: 300,
      clientY: 200,
      pointerType: "mouse",
    });
    fireEvent.pointerUp(window, {
      pointerId: 4,
      clientX: 300,
      clientY: 200,
      pointerType: "mouse",
    });

    // Zoom in twice (1 -> 2.0) and test bounded single-finger pan
    const zoomInBtn = within(main).getByRole("button", { name: "Zoom in" });
    const zoomOutBtn = within(main).getByRole("button", { name: "Zoom out" });
    expect(zoomOutBtn).toBeDisabled();
    expect(zoomInBtn).toBeEnabled();

    await user.click(zoomInBtn);
    expect(zoomOutBtn).toBeEnabled();
    await user.click(zoomInBtn);
    expect(Number(transformLayer.getAttribute("data-zoom-scale"))).toBe(2);
    // Centered at (500, 312.5) at 2x -> pan is (-500, -312.5)
    expect(Number(transformLayer.getAttribute("data-pan-x"))).toBe(-500);
    expect(Number(transformLayer.getAttribute("data-pan-y"))).toBe(-312.5);

    // Pan left/up beyond max negative bound [-1000, -625] -> clamped to [-1000, -625]
    fireEvent.pointerDown(stage, {
      pointerId: 5,
      clientX: 700,
      clientY: 500,
      pointerType: "touch",
    });
    fireEvent.pointerMove(window, {
      pointerId: 5,
      clientX: 0,
      clientY: 0,
      pointerType: "touch",
    });
    expect(Number(transformLayer.getAttribute("data-pan-x"))).toBe(-1000);
    expect(Number(transformLayer.getAttribute("data-pan-y"))).toBe(-625);

    // Pan right/down beyond 0 -> clamped to (0, 0)
    fireEvent.pointerMove(window, {
      pointerId: 5,
      clientX: 2000,
      clientY: 2000,
      pointerType: "touch",
    });
    expect(Number(transformLayer.getAttribute("data-pan-x"))).toBe(0);
    expect(Number(transformLayer.getAttribute("data-pan-y"))).toBe(0);

    fireEvent.pointerUp(window, {
      pointerId: 5,
      clientX: 2000,
      clientY: 2000,
      pointerType: "touch",
    });
    expect(haClient.getServiceCalls()).toEqual([]);
  });

  it("toggles pin twice on rapid double-click without resetting zoom, and resets on stage background double-tap", async () => {
    const user = userEvent.setup();
    const { configLoader, haClient } = createViewportTestSetup();
    render(<App haClient={haClient} configLoader={configLoader} />);

    const baseImg = await screen.findByRole("img", { name: "Main Hall floorplan" });
    const main = screen.getByRole("main");
    const stage = within(main).getByTestId("floorplan-stage");
    const transformLayer = within(main).getByTestId("floorplan-transform-layer");
    const hallLampPin = within(main).getByRole("button", { name: /Hall Lamp/i });
    const zoomInBtn = within(main).getByRole("button", { name: "Zoom in" });

    vi.spyOn(stage, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      right: 1000,
      bottom: 625,
      width: 1000,
      height: 625,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    // Zoom in to 2.0x
    await user.click(zoomInBtn);
    await user.click(zoomInBtn);
    expect(Number(transformLayer.getAttribute("data-zoom-scale"))).toBe(2);

    // Rapid double-click on pin toggles twice and preserves 2.0x zoom
    await user.dblClick(hallLampPin);
    expect(haClient.getServiceCalls()).toHaveLength(2);
    expect(Number(transformLayer.getAttribute("data-zoom-scale"))).toBe(2);

    // Two taps on stage background > DOUBLE_TAP_DELAY_MS (300ms) apart do NOT reset zoom
    let nowMs = 1000;
    vi.spyOn(Date, "now").mockImplementation(() => nowMs);

    fireEvent.pointerDown(baseImg, { pointerId: 1, clientX: 500, clientY: 300, pointerType: "touch" });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 500, clientY: 300, pointerType: "touch" });

    nowMs = 1350; // 350ms > 300ms
    fireEvent.pointerDown(baseImg, { pointerId: 2, clientX: 500, clientY: 300, pointerType: "touch" });
    fireEvent.pointerUp(window, { pointerId: 2, clientX: 500, clientY: 300, pointerType: "touch" });
    expect(Number(transformLayer.getAttribute("data-zoom-scale"))).toBe(2);

    // Rapid second tap within 300ms on stage background resets transform to (1, 0, 0)
    nowMs = 1550; // 200ms <= 300ms after 1350ms
    fireEvent.pointerDown(baseImg, { pointerId: 3, clientX: 500, clientY: 300, pointerType: "touch" });
    fireEvent.pointerUp(window, { pointerId: 3, clientX: 500, clientY: 300, pointerType: "touch" });

    expect(transformLayer).toHaveAttribute("data-zoom-scale", "1");
    expect(transformLayer).toHaveAttribute("data-pan-x", "0");
    expect(transformLayer).toHaveAttribute("data-pan-y", "0");
  });

  it("retries signed asset URL refresh on base/overlay img error with a strict per-asset retry cap", async () => {
    let version = 1;
    const resolveAssetUrl = vi.fn(async (relPath: string) => {
      return `/api/ha_enhance/assets/${relPath}?authSig=v${version}`;
    });
    const config: DashboardConfig = {
      schemaVersion: 1,
      dashboard: { title: "Signed Retry Test", defaultFloorId: "hall" },
      floors: [
        {
          id: "hall",
          name: "Main Hall",
          order: 0,
          v2d: {
            baseImage: "floors/hall.png",
            sourceWidth: 1600,
            sourceHeight: 1000,
            overlays: [
              {
                id: "ov-lamp",
                entityId: "light.test_hall_lamp",
                image: "overlays/lamp.webp",
                cropX: 0,
                cropY: 0,
                width: 200,
                height: 200,
                sourceWidth: 1600,
                sourceHeight: 1000,
              },
            ],
          },
        },
      ],
      entities: [
        {
          id: "pin-hall-lamp",
          entityId: "light.test_hall_lamp",
          floorId: "hall",
          kind: "light",
          label: "Hall Lamp",
          views: { v2d: { x: 0.25, y: 0.25 } },
        },
      ],
    };

    const invalidateAssetCache = vi.fn();
    const configLoader: ConfigLoader = {
      async loadConfig() {
        return config;
      },
      resolveAssetUrl,
      invalidateAssetCache,
    };
    const haClient = new FakeHaClient(
      {
        "light.test_hall_lamp": {
          entity_id: "light.test_hall_lamp",
          state: "on",
          attributes: { brightness: 255 },
        },
      },
      { initialStatus: "disconnected", autoApply: true },
    );

    render(<App haClient={haClient} configLoader={configLoader} />);

    const baseImg = (await screen.findByRole("img", {
      name: "Main Hall floorplan",
    })) as HTMLImageElement;
    const overlayImg = screen
      .getByRole("main")
      .querySelector('img[data-overlay-entity="light.test_hall_lamp"]') as HTMLImageElement;

    expect(baseImg.getAttribute("src")).toContain("authSig=v1");
    expect(overlayImg.getAttribute("src")).toContain("authSig=v1");

    const callsAfterInit = resolveAssetUrl.mock.calls.length;

    // First image error triggers forced re-sign refresh -> invalidates cache and updates to authSig=v2
    version = 2;
    await act(async () => {
      fireEvent.error(baseImg);
      await Promise.resolve();
    });

    expect(invalidateAssetCache).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => {
      expect(baseImg.getAttribute("src")).toContain("authSig=v2");
      expect(overlayImg.getAttribute("src")).toContain("authSig=v2");
    });

    // Repeated errors on a permanently missing overlay stop after bounded retries (no infinite loop)
    version = 3;
    for (let i = 0; i < 6; i += 1) {
      await act(async () => {
        fireEvent.error(overlayImg);
        await Promise.resolve();
      });
    }

    const callsAfterSpam = resolveAssetUrl.mock.calls.length;
    // Initial (2 assets) + 1 base retry (2 assets) + at most 2 overlay retries (<= 4 calls)
    expect(callsAfterSpam - callsAfterInit).toBeLessThanOrEqual(6);

    // Further error after cap should trigger zero additional calls
    const callsBeforeExtra = resolveAssetUrl.mock.calls.length;
    await act(async () => {
      fireEvent.error(overlayImg);
      await Promise.resolve();
    });
    expect(resolveAssetUrl.mock.calls.length).toBe(callsBeforeExtra);
  });
});
