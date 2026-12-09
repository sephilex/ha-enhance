import { createStore, type StoreApi } from "zustand/vanilla";
import type {
  CallServiceParams,
  ConfigLoader,
  ConnectionStatus,
  HaClientAdapter,
  HaEntityState,
} from "../contracts";
import type { DashboardConfig, FloorConfig } from "../schema/dashboardConfig";
import { resolveEntityKind } from "./entityHelpers";

export type ModalMode = "control" | "camera";

export interface ActiveModalState {
  entityId: string;
  mode: ModalMode;
}

export interface DashboardStoreState {
  config: DashboardConfig | null;
  loading: boolean;
  error: string | null;
  activeFloorId: string | null;
  connectionStatus: ConnectionStatus;
  entities: Record<string, HaEntityState>;
  activeModal: ActiveModalState | null;
  pendingEntityIds: Record<string, boolean>;
  assetUrls: Record<string, string>;

  initialize: () => Promise<() => void>;
  setActiveFloor: (floorId: string) => void;
  openEntityControl: (entityId: string, mode?: ModalMode) => void;
  closeEntityControl: () => void;
  toggleLight: (entityId: string) => Promise<void>;
  callEntityService: (entityId: string, params: CallServiceParams) => Promise<void>;
}

export type DashboardStore = StoreApi<DashboardStoreState>;

function pickDefaultFloorId(config: DashboardConfig): string | null {
  if (
    config.dashboard.defaultFloorId &&
    config.floors.some((floor) => floor.id === config.dashboard.defaultFloorId)
  ) {
    return config.dashboard.defaultFloorId;
  }
  const sorted = [...config.floors].sort((a, b) => a.order - b.order);
  return sorted[0]?.id ?? null;
}

function collectFloorAssetPaths(floors: FloorConfig[]): string[] {
  const paths = new Set<string>();
  for (const floor of floors) {
    paths.add(floor.v2d.baseImage);
    if (floor.v2d.floorPlanImage) {
      paths.add(floor.v2d.floorPlanImage);
    }
    for (const overlay of floor.v2d.overlays ?? []) {
      paths.add(overlay.image);
    }
  }
  return Array.from(paths);
}

async function resolveAllAssetUrls(
  configLoader: ConfigLoader,
  paths: string[],
): Promise<Record<string, string>> {
  const entries = await Promise.all(
    paths.map(async (relPath) => {
      const resolved = await configLoader.resolveAssetUrl(relPath);
      return [relPath, resolved] as const;
    }),
  );
  return Object.fromEntries(entries);
}

/**
 * Create an isolated Zustand store bound to a specific HaClientAdapter + ConfigLoader.
 */
export function createDashboardStore(
  haClient: HaClientAdapter,
  configLoader: ConfigLoader,
): DashboardStore {
  return createStore<DashboardStoreState>((set, get) => ({
    config: null,
    loading: true,
    error: null,
    activeFloorId: null,
    connectionStatus: haClient.getConnectionStatus(),
    entities: {},
    activeModal: null,
    pendingEntityIds: {},
    assetUrls: {},

    async initialize() {
      set({ loading: true, error: null });

      const unsubEntities = haClient.subscribeEntities((states) => {
        set({ entities: states });
      });
      const unsubConnection = haClient.subscribeConnection((status) => {
        set({ connectionStatus: status });
      });

      let active = true;
      try {
        const config = await configLoader.loadConfig();
        const assetPaths = collectFloorAssetPaths(config.floors);
        const assetUrls = await resolveAllAssetUrls(configLoader, assetPaths);
        await haClient.connect();

        if (active) {
          set({
            config,
            assetUrls,
            activeFloorId: get().activeFloorId ?? pickDefaultFloorId(config),
            loading: false,
            error: null,
          });
        }
      } catch (err) {
        if (active) {
          set({
            loading: false,
            error: err instanceof Error ? err.message : "Failed to initialize dashboard",
          });
        }
      }

      return () => {
        active = false;
        unsubEntities();
        unsubConnection();
      };
    },

    setActiveFloor(floorId: string) {
      const config = get().config;
      if (config && !config.floors.some((floor) => floor.id === floorId)) {
        return;
      }
      set({ activeFloorId: floorId });
    },

    openEntityControl(entityId: string, mode?: ModalMode) {
      const config = get().config;
      const binding = config?.entities.find((item) => item.entityId === entityId);
      const kind = resolveEntityKind(entityId, binding);
      const resolvedMode: ModalMode = mode ?? (kind === "camera" ? "camera" : "control");
      set({
        activeModal: {
          entityId,
          mode: resolvedMode,
        },
      });
    },

    closeEntityControl() {
      set({ activeModal: null });
    },

    async toggleLight(entityId: string) {
      await get().callEntityService(entityId, {
        domain: "light",
        service: "toggle",
        target: { entity_id: entityId },
      });
    },

    async callEntityService(entityId: string, params: CallServiceParams) {
      set((state) => ({
        error: null,
        pendingEntityIds: { ...state.pendingEntityIds, [entityId]: true },
      }));

      try {
        await haClient.callService(params);
      } catch (err) {
        set({
          error: err instanceof Error ? err.message : "Service call failed",
        });
      } finally {
        set((state) => {
          const nextPending = { ...state.pendingEntityIds };
          delete nextPending[entityId];
          return { pendingEntityIds: nextPending };
        });
      }
    },
  }));
}
