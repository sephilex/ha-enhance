// @vitest-environment node
import { describe, expect, it } from "vitest";
import { FloorManifestV1Schema } from "../schema/dashboardConfig";
import groundManifestRaw from "./manifests/ground.manifest.json";
import upperManifestRaw from "./manifests/upper.manifest.json";

const OVERLAY_HASHED_WEBP_RE = /^demo\/[a-z0-9-]+\.[a-f0-9]{10}\.webp$/;
const PUBLIC_ROOT_URL = new URL("../../public/", import.meta.url);

interface NodeFsSubset {
  existsSync(target: URL): boolean;
  statSync(target: URL): { size: number };
}

async function loadNodeFs(): Promise<NodeFsSubset> {
  const moduleId = ["node", "fs"].join(":");
  return (await import(/* @vite-ignore */ moduleId)) as NodeFsSubset;
}

describe("Generated demo floor manifests & WebP overlay assets", () => {
  it("validates ground and upper manifests against FloorManifestV1Schema and checks asset existence", async () => {
    const fs = await loadNodeFs();
    const ground = FloorManifestV1Schema.parse(groundManifestRaw);
    const upper = FloorManifestV1Schema.parse(upperManifestRaw);

    expect(ground.floorId).toBe("ground");
    expect(upper.floorId).toBe("upper");
    expect(ground.overlays).toHaveLength(2);
    expect(upper.overlays).toHaveLength(2);

    for (const manifest of [ground, upper]) {
      const baseAssetUrl = new URL(manifest.baseImage, PUBLIC_ROOT_URL);
      expect(fs.existsSync(baseAssetUrl)).toBe(true);
      expect(fs.statSync(baseAssetUrl).size).toBeGreaterThan(0);

      for (const overlay of manifest.overlays) {
        expect(overlay.image).toMatch(OVERLAY_HASHED_WEBP_RE);
        expect(overlay.width).toBeLessThan(manifest.sourceWidth);
        expect(overlay.height).toBeLessThan(manifest.sourceHeight);

        const overlayAssetUrl = new URL(overlay.image, PUBLIC_ROOT_URL);
        expect(fs.existsSync(overlayAssetUrl)).toBe(true);
        expect(fs.statSync(overlayAssetUrl).size).toBeGreaterThan(0);
      }
    }
  });
});
