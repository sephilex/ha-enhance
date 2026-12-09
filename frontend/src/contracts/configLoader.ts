import type { DashboardConfig } from "../schema/dashboardConfig";

/**
 * Top-level loader for versioned dashboard configuration and floorplan media URLs.
 */
export interface ConfigLoader {
  loadConfig(): Promise<DashboardConfig>;
  loadRawConfig?(): Promise<unknown>;
  resolveAssetUrl(relativePath: string): Promise<string> | string;
  getRefreshIntervalMs?(): number;
  invalidateAssetCache?(relativePath?: string): void;
}
