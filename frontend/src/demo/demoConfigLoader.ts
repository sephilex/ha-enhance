import { FakeHaClient } from "../adapters/fakeHaClient";
import type { ConfigLoader } from "../contracts";
import { DashboardConfigSchema, type DashboardConfig } from "../schema/dashboardConfig";
import { DEMO_DASHBOARD_CONFIG, createDemoInitialStates } from "./demoConfig";

const EXTERNAL_PROTOCOL_RE = /^(?:https?:|data:|blob:)/i;

function normalizeBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim();
  if (!trimmed) {
    return "/";
  }
  return trimmed.endsWith("/") ? trimmed : `${trimmed}/`;
}

/**
 * ConfigLoader serving the sanitized in-repo Demo configuration and public SVG assets.
 */
export class DemoConfigLoader implements ConfigLoader {
  private readonly baseUrl: string;

  constructor(baseUrl: string = import.meta.env.BASE_URL ?? "/") {
    this.baseUrl = normalizeBaseUrl(baseUrl);
  }

  async loadConfig(): Promise<DashboardConfig> {
    return DashboardConfigSchema.parse(DEMO_DASHBOARD_CONFIG);
  }

  resolveAssetUrl(relativePath: string): string {
    if (EXTERNAL_PROTOCOL_RE.test(relativePath)) {
      return relativePath;
    }
    const cleanRelative = relativePath.replace(/^\/+/, "");
    return `${this.baseUrl}${cleanRelative}`;
  }
}

export { createDemoInitialStates };

/**
 * Create a pre-populated FakeHaClient configured for Demo runtime.
 */
export function createDemoHaClient(configLoader: ConfigLoader = new DemoConfigLoader()): FakeHaClient {
  const client = new FakeHaClient(createDemoInitialStates(), {
    initialStatus: "disconnected",
    autoApply: true,
  });

  const resolvedSnapshot = configLoader.resolveAssetUrl("demo/camera-porch.svg");
  const snapshotUrl = typeof resolvedSnapshot === "string" ? resolvedSnapshot : "demo/camera-porch.svg";

  client.setCameraCapabilities("camera.demo_front_porch", {
    snapshotUrl,
    streamTypes: ["snapshot"],
  });

  return client;
}
