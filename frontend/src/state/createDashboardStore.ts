import { createStore, type StoreApi } from "zustand/vanilla";
import type {
  CallServiceParams,
  ConfigLoader,
  ConnectionStatus,
  HaClientAdapter,
  HaEntityState,
} from "../contracts";
import {
  DEFAULT_LOCALE,
  disconnectedMidFlight,
  serviceFailed,
  serviceTimeout,
  type Locale,
} from "../i18n/messages";
import type { DashboardConfig, FloorConfig } from "../schema/dashboardConfig";
import {
  parseDashboardConfigTolerant,
  type ConfigDiagnosticIssue,
  type SchemaVersionWarning,
} from "../schema/tolerantConfig";
import { resolveEntityKind } from "./entityHelpers";
import {
  computeOptimisticPatch,
  doesStateConfirmOverride,
  isStaleEntityUpdate,
  matchesOptimisticExpectation,
  projectEntities,
  resolveDomainTimeoutMs,
  type OptimisticEntry,
  type OptimisticTimeoutPolicy,
} from "./optimisticEngine";

export type ModalMode = "control" | "camera";

export interface ActiveModalState {
  entityId: string;
  mode: ModalMode;
}

export interface DashboardStoreOptions {
  optimisticTimeouts?: OptimisticTimeoutPolicy;
  locale?: Locale;
  assetRefreshIntervalMs?: number;
}

const MAX_TOASTS = 5;
const DEFAULT_ASSET_REFRESH_INTERVAL_MS = 285_000;

export interface ToastNotification {
  id: string;
  message: string;
  severity: "error" | "warning" | "info";
  entityId: string;
}

function appendToasts(
  existing: ToastNotification[],
  incoming: ToastNotification[],
): ToastNotification[] {
  const incomingEntities = new Set(incoming.map((toast) => toast.entityId));
  const filtered = existing.filter((toast) => !incomingEntities.has(toast.entityId));
  return [...filtered, ...incoming].slice(-MAX_TOASTS);
}

interface InternalPendingOp {
  token: string;
  entityId: string;
  label: string;
  timeoutMs: number;
  timerId: ReturnType<typeof setTimeout> | null;
  entry: OptimisticEntry | null;
}

export interface DashboardStoreState {
  config: DashboardConfig | null;
  loading: boolean;
  error: string | null;
  activeFloorId: string | null;
  connectionStatus: ConnectionStatus;
  entities: Record<string, HaEntityState>;
  confirmedEntities: Record<string, HaEntityState>;
  activeModal: ActiveModalState | null;
  pendingEntityIds: Record<string, boolean>;
  pendingTokens: Record<string, string>;
  toasts: ToastNotification[];
  locale: Locale;
  assetUrls: Record<string, string>;
  configDiagnostics: ConfigDiagnosticIssue[];
  schemaVersionWarning: SchemaVersionWarning | null;
  hasEntitySnapshot: boolean;
  diagnosticsOpen: boolean;

  initialize: () => Promise<() => void>;
  refreshAssetUrls: (options?: { force?: boolean }) => Promise<void>;
  setActiveFloor: (floorId: string) => void;
  openEntityControl: (entityId: string, mode?: ModalMode) => void;
  closeEntityControl: () => void;
  openDiagnostics: () => void;
  closeDiagnostics: () => void;
  toggleDiagnostics: () => void;
  toggleLight: (entityId: string) => Promise<void>;
  toggleSwitch: (entityId: string) => Promise<void>;
  callEntityService: (entityId: string, params: CallServiceParams) => Promise<boolean>;
  turnOffLights: (entityIds: string[]) => Promise<void>;
  dismissToast: (id: string) => void;
  setLocale: (locale: Locale) => void;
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

function areAssetUrlMapsEqual(
  prev: Record<string, string>,
  next: Record<string, string>,
): boolean {
  const prevKeys = Object.keys(prev);
  const nextKeys = Object.keys(next);
  if (prevKeys.length !== nextKeys.length) {
    return false;
  }
  for (const key of nextKeys) {
    if (prev[key] !== next[key]) {
      return false;
    }
  }
  return true;
}

function extractOverrides(ops: ReadonlyMap<string, InternalPendingOp>): Map<string, OptimisticEntry> {
  const overrides = new Map<string, OptimisticEntry>();
  for (const [entityId, op] of ops.entries()) {
    if (op.entry !== null) {
      overrides.set(entityId, op.entry);
    }
  }
  return overrides;
}

function buildPendingFlags(ops: ReadonlyMap<string, InternalPendingOp>): Record<string, boolean> {
  const flags: Record<string, boolean> = {};
  for (const entityId of ops.keys()) {
    flags[entityId] = true;
  }
  return flags;
}

function buildPendingTokens(ops: ReadonlyMap<string, InternalPendingOp>): Record<string, string> {
  const tokens: Record<string, string> = {};
  for (const [entityId, op] of ops.entries()) {
    tokens[entityId] = op.token;
  }
  return tokens;
}

function clearPendingTimer(op: InternalPendingOp | undefined): void {
  if (op?.timerId !== null && op?.timerId !== undefined) {
    clearTimeout(op.timerId);
    op.timerId = null;
  }
}

/**
 * Create an isolated Zustand store bound to a specific HaClientAdapter + ConfigLoader.
 */
export function createDashboardStore(
  haClient: HaClientAdapter,
  configLoader: ConfigLoader,
  options: DashboardStoreOptions = {},
): DashboardStore {
  const locale: Locale = options.locale ?? DEFAULT_LOCALE;
  const pendingOperations = new Map<string, InternalPendingOp>();
  let opSeq = 0;
  let toastSeq = 0;
  let activeInitEpoch = 0;
  let refreshAssetUrlsPromise: Promise<void> | null = null;
  let refreshInFlightForced = false;
  let activeCleanupAssetRefresh: (() => void) | null = null;
  let rawConfigPayload: unknown;
  let hasRawConfigPayload = false;

  const createToast = (
    entityId: string,
    message: string,
    severity: ToastNotification["severity"],
  ): ToastNotification => {
    toastSeq += 1;
    return {
      id: `toast-${toastSeq}`,
      message,
      severity,
      entityId,
    };
  };

  const clearAllPendingOperations = () => {
    for (const op of pendingOperations.values()) {
      clearPendingTimer(op);
    }
    pendingOperations.clear();
  };

  return createStore<DashboardStoreState>((set, get) => ({
    config: null,
    loading: true,
    error: null,
    activeFloorId: null,
    connectionStatus: haClient.getConnectionStatus(),
    entities: {},
    confirmedEntities: {},
    activeModal: null,
    pendingEntityIds: {},
    pendingTokens: {},
    toasts: [],
    locale,
    assetUrls: {},
    configDiagnostics: [],
    schemaVersionWarning: null,
    hasEntitySnapshot: false,
    diagnosticsOpen: false,

    async initialize() {
      activeCleanupAssetRefresh?.();
      activeCleanupAssetRefresh = null;
      activeInitEpoch += 1;
      const initEpoch = activeInitEpoch;

      set({
        loading: true,
        error: null,
        hasEntitySnapshot: false,
        configDiagnostics: [],
        schemaVersionWarning: null,
      });

      const unsubEntities = haClient.subscribeEntities((incomingStates) => {
        const prevConfirmed = get().confirmedEntities;
        const nextConfirmed: Record<string, HaEntityState> = {};

        for (const [entityId, incoming] of Object.entries(incomingStates)) {
          const existing = prevConfirmed[entityId];
          if (isStaleEntityUpdate(incoming, existing)) {
            if (existing) {
              nextConfirmed[entityId] = existing;
            }
            continue;
          }

          nextConfirmed[entityId] = incoming;

          const activeOp = pendingOperations.get(entityId);
          if (activeOp?.entry) {
            if (doesStateConfirmOverride(incoming, activeOp.entry, existing)) {
              clearPendingTimer(activeOp);
              pendingOperations.delete(entityId);
            } else if (
              !matchesOptimisticExpectation(
                incoming,
                activeOp.entry.expectedState,
                activeOp.entry.expectedAttributes,
              )
            ) {
              activeOp.entry.sawIntermediateMismatch = true;
            }
          }
        }

        set({
          hasEntitySnapshot: true,
          confirmedEntities: nextConfirmed,
          entities: projectEntities(nextConfirmed, extractOverrides(pendingOperations)),
          pendingEntityIds: buildPendingFlags(pendingOperations),
          pendingTokens: buildPendingTokens(pendingOperations),
        });
      });

      const unsubConnection = haClient.subscribeConnection((status) => {
        const prevStatus = get().connectionStatus;
        const lostConnectionMidFlight =
          prevStatus === "connected" &&
          (status === "disconnected" || status === "reconnecting" || status === "error");

        if (lostConnectionMidFlight && pendingOperations.size > 0) {
          const currentLocale = get().locale;
          const rollbackToasts: ToastNotification[] = [];
          for (const op of pendingOperations.values()) {
            clearPendingTimer(op);
            rollbackToasts.push(
              createToast(
                op.entityId,
                disconnectedMidFlight({ label: op.label }, currentLocale),
                "error",
              ),
            );
          }
          pendingOperations.clear();

          const confirmedNow = get().confirmedEntities;
          set((state) => ({
            connectionStatus: status,
            entities: confirmedNow,
            pendingEntityIds: {},
            pendingTokens: {},
            toasts: appendToasts(state.toasts, rollbackToasts),
          }));
          return;
        }

        set({ connectionStatus: status });
      });

      let active = true;
      let refreshTimerId: ReturnType<typeof setInterval> | null = null;
      let visibilityListener: (() => void) | null = null;

      const cleanupAssetRefresh = () => {
        if (refreshTimerId !== null) {
          clearInterval(refreshTimerId);
          refreshTimerId = null;
        }
        if (visibilityListener && typeof document !== "undefined") {
          document.removeEventListener("visibilitychange", visibilityListener);
          visibilityListener = null;
        }
        if (activeCleanupAssetRefresh === cleanupAssetRefresh) {
          activeCleanupAssetRefresh = null;
        }
      };
      activeCleanupAssetRefresh = cleanupAssetRefresh;

      try {
        const rawPayload = configLoader.loadRawConfig
          ? await configLoader.loadRawConfig()
          : await configLoader.loadConfig();

        if (active && initEpoch === activeInitEpoch) {
          rawConfigPayload = rawPayload;
          hasRawConfigPayload = true;
          const parsed = parseDashboardConfigTolerant(rawPayload, get().locale);

          if (parsed.config === null) {
            set({
              config: null,
              configDiagnostics: parsed.issues,
              schemaVersionWarning: parsed.schemaVersionWarning,
              loading: false,
              error:
                parsed.schemaVersionWarning?.message ??
                parsed.issues[0]?.message ??
                "Invalid dashboard configuration",
            });
          } else {
            const assetPaths = collectFloorAssetPaths(parsed.config.floors);
            const assetUrls = await resolveAllAssetUrls(configLoader, assetPaths);
            if (active && initEpoch === activeInitEpoch) {
              await haClient.connect();
            }

            if (active && initEpoch === activeInitEpoch) {
              set({
                config: parsed.config,
                configDiagnostics: parsed.issues,
                schemaVersionWarning: parsed.schemaVersionWarning,
                assetUrls,
                activeFloorId: get().activeFloorId ?? pickDefaultFloorId(parsed.config),
                loading: false,
                error: null,
              });

              const intervalMs =
                options.assetRefreshIntervalMs ??
                configLoader.getRefreshIntervalMs?.() ??
                DEFAULT_ASSET_REFRESH_INTERVAL_MS;
              if (intervalMs > 0) {
                refreshTimerId = setInterval(() => {
                  if (!active || initEpoch !== activeInitEpoch) {
                    return;
                  }
                  void get()
                    .refreshAssetUrls()
                    .catch(() => undefined);
                }, intervalMs);
              }

              if (typeof document !== "undefined") {
                visibilityListener = () => {
                  if (!active || initEpoch !== activeInitEpoch) {
                    return;
                  }
                  if (document.visibilityState === "visible") {
                    void get()
                      .refreshAssetUrls()
                      .catch(() => undefined);
                  }
                };
                document.addEventListener("visibilitychange", visibilityListener);
              }
            }
          }
        }
      } catch (err) {
        if (active && initEpoch === activeInitEpoch) {
          set({
            loading: false,
            error: err instanceof Error ? err.message : "Failed to initialize dashboard",
          });
        }
      }

      return () => {
        active = false;
        if (activeInitEpoch === initEpoch) {
          activeInitEpoch += 1;
        }
        cleanupAssetRefresh();
        unsubEntities();
        unsubConnection();
        clearAllPendingOperations();
      };
    },

    async refreshAssetUrls(refreshOptions?: { force?: boolean }) {
      const config = get().config;
      if (!config) {
        return;
      }
      const assetPaths = collectFloorAssetPaths(config.floors);
      if (assetPaths.length === 0) {
        return;
      }
      const force = refreshOptions?.force === true;
      if (refreshAssetUrlsPromise) {
        if (!force || refreshInFlightForced) {
          return refreshAssetUrlsPromise;
        }
        await refreshAssetUrlsPromise.catch(() => undefined);
        return get().refreshAssetUrls({ force: true });
      }

      const startEpoch = activeInitEpoch;
      refreshInFlightForced = force;
      const promise = (async () => {
        if (force) {
          configLoader.invalidateAssetCache?.();
        }
        const nextAssetUrls = await resolveAllAssetUrls(configLoader, assetPaths);
        if (startEpoch !== activeInitEpoch) {
          return;
        }
        if (!areAssetUrlMapsEqual(get().assetUrls, nextAssetUrls)) {
          set({ assetUrls: nextAssetUrls });
        }
      })().finally(() => {
        if (refreshAssetUrlsPromise === promise) {
          refreshAssetUrlsPromise = null;
          refreshInFlightForced = false;
        }
      });

      refreshAssetUrlsPromise = promise;
      return promise;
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

    openDiagnostics() {
      set({ diagnosticsOpen: true });
    },

    closeDiagnostics() {
      set({ diagnosticsOpen: false });
    },

    toggleDiagnostics() {
      set((state) => ({ diagnosticsOpen: !state.diagnosticsOpen }));
    },

    async toggleLight(entityId: string) {
      await get().callEntityService(entityId, {
        domain: "light",
        service: "toggle",
        target: { entity_id: entityId },
      });
    },

    async toggleSwitch(entityId: string) {
      await get().callEntityService(entityId, {
        domain: "switch",
        service: "toggle",
        target: { entity_id: entityId },
      });
    },

    dismissToast(id: string) {
      set((state) => ({
        toasts: state.toasts.filter((toast) => toast.id !== id),
      }));
    },

    setLocale(nextLocale: Locale) {
      if (get().locale === nextLocale) {
        return;
      }
      if (hasRawConfigPayload) {
        const reparsed = parseDashboardConfigTolerant(rawConfigPayload, nextLocale);
        set((state) => ({
          locale: nextLocale,
          configDiagnostics: reparsed.issues,
          schemaVersionWarning: reparsed.schemaVersionWarning,
          error:
            reparsed.config === null
              ? (reparsed.schemaVersionWarning?.message ??
                reparsed.issues[0]?.message ??
                "Invalid dashboard configuration")
              : state.error,
        }));
        return;
      }
      set({ locale: nextLocale });
    },

    async callEntityService(entityId: string, params: CallServiceParams) {
      const stateNow = get();
      const binding = stateNow.config?.entities.find((item) => item.entityId === entityId);
      const domain = params.domain || resolveEntityKind(entityId, binding);
      const label = binding?.label ?? entityId;
      const currentEffective = stateNow.entities[entityId];
      const prevConfirmed = stateNow.confirmedEntities[entityId];
      const patch = computeOptimisticPatch(currentEffective, entityId, params);

      const previousOp = pendingOperations.get(entityId);
      clearPendingTimer(previousOp);

      opSeq += 1;
      const token = `op-${opSeq}`;
      const timeoutMs = resolveDomainTimeoutMs(domain, options.optimisticTimeouts);

      const entry: OptimisticEntry | null = patch
        ? {
            entityId,
            token,
            domain,
            label,
            timeoutMs,
            optimisticEntity: patch.optimisticEntity,
            expectedState: patch.expectedState,
            expectedAttributes: patch.expectedAttributes,
            previousConfirmedState: prevConfirmed?.state,
            previousConfirmedUpdatedAt: prevConfirmed?.last_updated,
            previousConfirmedAttributes: prevConfirmed ? { ...prevConfirmed.attributes } : undefined,
            sawIntermediateMismatch: false,
          }
        : null;

      const timerId = setTimeout(() => {
        const currentOp = pendingOperations.get(entityId);
        if (!currentOp || currentOp.token !== token) {
          return;
        }
        pendingOperations.delete(entityId);
        const confirmedNow = get().confirmedEntities;
        const message = serviceTimeout({ label, timeoutMs }, get().locale);
        set((state) => ({
          entities: projectEntities(confirmedNow, extractOverrides(pendingOperations)),
          pendingEntityIds: buildPendingFlags(pendingOperations),
          pendingTokens: buildPendingTokens(pendingOperations),
          toasts: appendToasts(state.toasts, [createToast(entityId, message, "warning")]),
        }));
      }, timeoutMs);

      pendingOperations.set(entityId, {
        token,
        entityId,
        label,
        timeoutMs,
        timerId,
        entry,
      });

      set({
        error: null,
        entities: projectEntities(stateNow.confirmedEntities, extractOverrides(pendingOperations)),
        pendingEntityIds: buildPendingFlags(pendingOperations),
        pendingTokens: buildPendingTokens(pendingOperations),
      });

      try {
        await haClient.callService(params);

        const currentOp = pendingOperations.get(entityId);
        if (currentOp && currentOp.token === token && currentOp.entry === null) {
          clearPendingTimer(currentOp);
          pendingOperations.delete(entityId);
          const confirmedNow = get().confirmedEntities;
          set({
            entities: projectEntities(confirmedNow, extractOverrides(pendingOperations)),
            pendingEntityIds: buildPendingFlags(pendingOperations),
            pendingTokens: buildPendingTokens(pendingOperations),
          });
        }
        return true;
      } catch (err) {
        const currentOp = pendingOperations.get(entityId);
        if (!currentOp || currentOp.token !== token) {
          return false;
        }
        clearPendingTimer(currentOp);
        pendingOperations.delete(entityId);

        const reason = err instanceof Error ? err.message : "Service call failed";
        const message = serviceFailed({ label, reason }, get().locale);
        const confirmedNow = get().confirmedEntities;
        set((state) => ({
          entities: projectEntities(confirmedNow, extractOverrides(pendingOperations)),
          pendingEntityIds: buildPendingFlags(pendingOperations),
          pendingTokens: buildPendingTokens(pendingOperations),
          toasts: appendToasts(state.toasts, [createToast(entityId, message, "error")]),
        }));
        return false;
      }
    },

    async turnOffLights(entityIds: string[]) {
      const uniqueIds: string[] = [];
      const seen = new Set<string>();
      for (const id of entityIds) {
        if (id && !seen.has(id)) {
          seen.add(id);
          uniqueIds.push(id);
        }
      }
      if (uniqueIds.length === 0) {
        return;
      }

      const stateNow = get();
      const timeoutMs = resolveDomainTimeoutMs("light", options.optimisticTimeouts);
      const dispatchedOps: Array<{ entityId: string; token: string; label: string }> = [];

      for (const entityId of uniqueIds) {
        const binding = stateNow.config?.entities.find((item) => item.entityId === entityId);
        const label = binding?.label ?? entityId;
        const currentEffective = stateNow.entities[entityId];
        const prevConfirmed = stateNow.confirmedEntities[entityId];
        const patch = computeOptimisticPatch(currentEffective, entityId, {
          domain: "light",
          service: "turn_off",
          target: { entity_id: entityId },
        });

        const previousOp = pendingOperations.get(entityId);
        clearPendingTimer(previousOp);

        opSeq += 1;
        const token = `op-${opSeq}`;

        const entry: OptimisticEntry | null = patch
          ? {
              entityId,
              token,
              domain: "light",
              label,
              timeoutMs,
              optimisticEntity: patch.optimisticEntity,
              expectedState: patch.expectedState,
              expectedAttributes: patch.expectedAttributes,
              previousConfirmedState: prevConfirmed?.state,
              previousConfirmedUpdatedAt: prevConfirmed?.last_updated,
              previousConfirmedAttributes: prevConfirmed
                ? { ...prevConfirmed.attributes }
                : undefined,
              sawIntermediateMismatch: false,
            }
          : null;

        const timerId = setTimeout(() => {
          const currentOp = pendingOperations.get(entityId);
          if (!currentOp || currentOp.token !== token) {
            return;
          }
          pendingOperations.delete(entityId);
          const confirmedNow = get().confirmedEntities;
          const message = serviceTimeout({ label, timeoutMs }, get().locale);
          set((state) => ({
            entities: projectEntities(confirmedNow, extractOverrides(pendingOperations)),
            pendingEntityIds: buildPendingFlags(pendingOperations),
            pendingTokens: buildPendingTokens(pendingOperations),
            toasts: appendToasts(state.toasts, [createToast(entityId, message, "warning")]),
          }));
        }, timeoutMs);

        pendingOperations.set(entityId, {
          token,
          entityId,
          label,
          timeoutMs,
          timerId,
          entry,
        });
        dispatchedOps.push({ entityId, token, label });
      }

      set({
        error: null,
        entities: projectEntities(stateNow.confirmedEntities, extractOverrides(pendingOperations)),
        pendingEntityIds: buildPendingFlags(pendingOperations),
        pendingTokens: buildPendingTokens(pendingOperations),
      });

      try {
        await haClient.callService({
          domain: "light",
          service: "turn_off",
          target: { entity_id: uniqueIds },
        });

        let clearedEntryless = false;
        for (const op of dispatchedOps) {
          const currentOp = pendingOperations.get(op.entityId);
          if (currentOp && currentOp.token === op.token && currentOp.entry === null) {
            clearPendingTimer(currentOp);
            pendingOperations.delete(op.entityId);
            clearedEntryless = true;
          }
        }
        if (clearedEntryless) {
          const confirmedNow = get().confirmedEntities;
          set({
            entities: projectEntities(confirmedNow, extractOverrides(pendingOperations)),
            pendingEntityIds: buildPendingFlags(pendingOperations),
            pendingTokens: buildPendingTokens(pendingOperations),
          });
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : "Service call failed";
        const currentLocale = get().locale;
        const rollbackToasts: ToastNotification[] = [];
        let rolledBackAny = false;

        for (const op of dispatchedOps) {
          const currentOp = pendingOperations.get(op.entityId);
          if (!currentOp || currentOp.token !== op.token) {
            continue;
          }
          clearPendingTimer(currentOp);
          pendingOperations.delete(op.entityId);
          rolledBackAny = true;
          rollbackToasts.push(
            createToast(op.entityId, serviceFailed({ label: op.label, reason }, currentLocale), "error"),
          );
        }

        if (rolledBackAny) {
          const confirmedNow = get().confirmedEntities;
          set((state) => ({
            entities: projectEntities(confirmedNow, extractOverrides(pendingOperations)),
            pendingEntityIds: buildPendingFlags(pendingOperations),
            pendingTokens: buildPendingTokens(pendingOperations),
            toasts: appendToasts(state.toasts, rollbackToasts),
          }));
        }
      }
    },
  }));
}
