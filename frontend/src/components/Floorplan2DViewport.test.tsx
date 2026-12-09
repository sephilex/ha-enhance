import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import App from "../App";
import { FakeHaClient } from "../adapters/fakeHaClient";
import type { ConfigLoader, HaEntityState } from "../contracts";
import type { DashboardConfig, FloorOverlay } from "../schema/dashboardConfig";
import {
  computeOverlayOpacity,
  computeOverlayPlacement,
  resolveOverlayBlendMode,
} from "./floorplanOverlayGeometry";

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
