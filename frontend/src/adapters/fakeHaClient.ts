import type {
  CallServiceParams,
  CameraCapabilities,
  ConnectionStatus,
  HaClientAdapter,
  HaEntityState,
} from "../contracts";

export interface DeferredServiceCall {
  id: number;
  params: CallServiceParams;
  resolve: () => void;
  reject: (err?: unknown) => void;
  timeout: () => void;
}

export interface FakeHaClientOptions {
  initialStatus?: ConnectionStatus;
  autoApply?: boolean;
}

function cloneStates(states: Record<string, HaEntityState>): Record<string, HaEntityState> {
  const copy: Record<string, HaEntityState> = {};
  for (const [key, value] of Object.entries(states)) {
    copy[key] = {
      ...value,
      attributes: { ...value.attributes },
    };
  }
  return copy;
}

function extractTargetEntityIds(params: CallServiceParams): string[] {
  const targetId = params.target?.entity_id ?? params.serviceData?.entity_id;
  if (typeof targetId === "string") {
    return [targetId];
  }
  if (Array.isArray(targetId)) {
    return targetId.filter((id): id is string => typeof id === "string");
  }
  return [];
}

/**
 * Controllable in-memory implementation of HaClientAdapter for Demo mode and deterministic tests.
 */
export class FakeHaClient implements HaClientAdapter {
  private states: Record<string, HaEntityState>;
  private status: ConnectionStatus;
  private autoApply: boolean;
  private deferredMode = false;
  private nextDeferredId = 1;
  private entityListeners = new Set<(states: Record<string, HaEntityState>) => void>();
  private connectionListeners = new Set<(status: ConnectionStatus) => void>();
  private serviceCalls: CallServiceParams[] = [];
  private pendingServiceCalls: DeferredServiceCall[] = [];
  private cameraCapabilities = new Map<string, CameraCapabilities>();

  constructor(
    initialStates: Record<string, HaEntityState> = {},
    options: FakeHaClientOptions = {},
  ) {
    this.states = cloneStates(initialStates);
    this.status = options.initialStatus ?? "disconnected";
    this.autoApply = options.autoApply ?? true;
  }

  async connect(): Promise<void> {
    this.emitConnectionStatus("connected");
  }

  async disconnect(): Promise<void> {
    this.emitConnectionStatus("disconnected");
  }

  getConnectionStatus(): ConnectionStatus {
    return this.status;
  }

  subscribeEntities(cb: (states: Record<string, HaEntityState>) => void): () => void {
    this.entityListeners.add(cb);
    cb(cloneStates(this.states));
    return () => {
      this.entityListeners.delete(cb);
    };
  }

  subscribeConnection(cb: (status: ConnectionStatus) => void): () => void {
    this.connectionListeners.add(cb);
    cb(this.status);
    return () => {
      this.connectionListeners.delete(cb);
    };
  }

  async callService(params: CallServiceParams): Promise<void> {
    const recorded: CallServiceParams = {
      ...params,
      ...(params.serviceData ? { serviceData: { ...params.serviceData } } : {}),
      ...(params.target ? { target: { ...params.target } } : {}),
    };
    this.serviceCalls.push(recorded);

    if (!this.deferredMode) {
      if (this.autoApply) {
        this.applyServiceEffect(recorded);
      }
      return;
    }

    return new Promise<void>((resolvePromise, rejectPromise) => {
      const id = this.nextDeferredId++;
      let settled = false;

      const cleanup = () => {
        this.pendingServiceCalls = this.pendingServiceCalls.filter((item) => item.id !== id);
      };

      const handle: DeferredServiceCall = {
        id,
        params: recorded,
        resolve: () => {
          if (settled) return;
          settled = true;
          cleanup();
          if (this.autoApply) {
            this.applyServiceEffect(recorded);
          }
          resolvePromise();
        },
        reject: (err = new Error("FakeHaClient service call rejected")) => {
          if (settled) return;
          settled = true;
          cleanup();
          rejectPromise(err instanceof Error ? err : new Error(String(err)));
        },
        timeout: () => {
          if (settled) return;
          settled = true;
          cleanup();
          rejectPromise(
            new Error(`Service call ${recorded.domain}.${recorded.service} timed out`),
          );
        },
      };

      this.pendingServiceCalls.push(handle);
    });
  }

  async getCameraCapabilities(entityId: string): Promise<CameraCapabilities> {
    const configured = this.cameraCapabilities.get(entityId);
    if (configured) {
      return configured;
    }
    return {
      snapshotUrl: "",
      streamTypes: ["snapshot"],
    };
  }

  setCameraCapabilities(entityId: string, caps: CameraCapabilities): void {
    this.cameraCapabilities.set(entityId, caps);
  }

  getStates(): Record<string, HaEntityState> {
    return cloneStates(this.states);
  }

  injectStates(states: Record<string, HaEntityState>): void {
    for (const [entityId, state] of Object.entries(states)) {
      this.states[entityId] = {
        ...state,
        attributes: { ...state.attributes },
      };
    }
    this.notifyEntities();
  }

  setEntityState(entityId: string, state: HaEntityState): void {
    this.setOfflineEntityState(entityId, state);
    this.notifyEntities();
  }

  /**
   * Mutate cached entity state quietly while disconnected to simulate remote HA updates
   * that reconcile upon reconnect.
   */
  setOfflineEntityState(entityId: string, state: HaEntityState): void {
    this.states[entityId] = {
      ...state,
      entity_id: state.entity_id || entityId,
      attributes: { ...state.attributes },
    };
  }

  getServiceCalls(): CallServiceParams[] {
    return [...this.serviceCalls];
  }

  clearServiceCalls(): void {
    this.serviceCalls = [];
  }

  setDeferredServiceCalls(enabled: boolean): void {
    this.deferredMode = enabled;
  }

  getPendingServiceCalls(): DeferredServiceCall[] {
    return [...this.pendingServiceCalls];
  }

  emitConnectionStatus(status: ConnectionStatus): void {
    this.status = status;
    for (const listener of this.connectionListeners) {
      listener(status);
    }
  }

  simulateDisconnect(): void {
    this.emitConnectionStatus("disconnected");
  }

  simulateReconnect(resyncedStates?: Record<string, HaEntityState>): void {
    if (resyncedStates !== undefined) {
      this.states = cloneStates(resyncedStates);
    }
    this.emitConnectionStatus("connected");
    this.notifyEntities();
  }

  private notifyEntities(): void {
    const snapshot = cloneStates(this.states);
    for (const listener of this.entityListeners) {
      listener(snapshot);
    }
  }

  private applyServiceEffect(params: CallServiceParams): void {
    const targetIds = extractTargetEntityIds(params);
    if (targetIds.length === 0) {
      return;
    }

    let changed = false;
    for (const entityId of targetIds) {
      const existing = this.states[entityId];
      if (!existing) {
        continue;
      }

      const next = this.computeNextEntityState(existing, params);
      if (next) {
        this.states[entityId] = next;
        changed = true;
      }
    }

    if (changed) {
      this.notifyEntities();
    }
  }

  private computeNextEntityState(
    current: HaEntityState,
    params: CallServiceParams,
  ): HaEntityState | null {
    const now = new Date().toISOString();
    const { domain, service, serviceData } = params;

    if (domain === "input_boolean") {
      if (service === "toggle") {
        const nextState = current.state === "on" ? "off" : "on";
        return {
          ...current,
          state: nextState,
          last_updated: now,
        };
      }
      if (service === "turn_on") {
        return {
          ...current,
          state: "on",
          last_updated: now,
        };
      }
      if (service === "turn_off") {
        return {
          ...current,
          state: "off",
          last_updated: now,
        };
      }
    }

    if (domain === "light" || domain === "switch") {
      if (service === "toggle") {
        const nextState = current.state === "on" ? "off" : "on";
        return {
          ...current,
          state: nextState,
          attributes: {
            ...current.attributes,
            ...(nextState === "on" && current.attributes.brightness === 0
              ? { brightness: 204 }
              : {}),
          },
          last_updated: now,
        };
      }
      if (service === "turn_on") {
        return {
          ...current,
          state: "on",
          attributes: {
            ...current.attributes,
            ...(serviceData ?? {}),
          },
          last_updated: now,
        };
      }
      if (service === "turn_off") {
        return {
          ...current,
          state: "off",
          last_updated: now,
        };
      }
    }

    if (domain === "climate") {
      if (service === "set_temperature") {
        const nextAttributes = { ...current.attributes };
        let updated = false;
        if (typeof serviceData?.temperature === "number") {
          nextAttributes.temperature = serviceData.temperature;
          updated = true;
        }
        if (typeof serviceData?.target_temp_low === "number") {
          nextAttributes.target_temp_low = serviceData.target_temp_low;
          updated = true;
        }
        if (typeof serviceData?.target_temp_high === "number") {
          nextAttributes.target_temp_high = serviceData.target_temp_high;
          updated = true;
        }
        if (updated) {
          return {
            ...current,
            attributes: nextAttributes,
            last_updated: now,
          };
        }
      }
      if (service === "set_hvac_mode" && typeof serviceData?.hvac_mode === "string") {
        return {
          ...current,
          state: serviceData.hvac_mode,
          last_updated: now,
        };
      }
      if (service === "set_fan_mode" && typeof serviceData?.fan_mode === "string") {
        return {
          ...current,
          attributes: {
            ...current.attributes,
            fan_mode: serviceData.fan_mode,
          },
          last_updated: now,
        };
      }
    }

    if (domain === "cover") {
      if (service === "open_cover") {
        return {
          ...current,
          state: "open",
          attributes: { ...current.attributes, current_position: 100 },
          last_updated: now,
        };
      }
      if (service === "close_cover") {
        return {
          ...current,
          state: "closed",
          attributes: { ...current.attributes, current_position: 0 },
          last_updated: now,
        };
      }
      if (service === "set_cover_position" && typeof serviceData?.position === "number") {
        const position = Math.max(0, Math.min(100, Math.round(serviceData.position)));
        return {
          ...current,
          state: position <= 0 ? "closed" : "open",
          attributes: { ...current.attributes, current_position: position },
          last_updated: now,
        };
      }
      if (service === "stop_cover") {
        return {
          ...current,
          state: current.attributes.current_position === 0 ? "closed" : "open",
          last_updated: now,
        };
      }
    }

    return null;
  }
}
