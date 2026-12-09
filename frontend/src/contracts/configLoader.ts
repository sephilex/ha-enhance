import type { DashboardConfig } from "../schema/dashboardConfig";

/**
 * Top-level loader for versioned dashboard configuration and floorplan media URLs.
 */
export interface ConfigLoader {
  loadConfig(): Promise<DashboardConfig>;
  resolveAssetUrl(relativePath: string): Promise<string> | string;
}
