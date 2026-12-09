import {
  callService,
  createConnection,
  createLongLivedTokenAuth,
  ERR_CANNOT_CONNECT,
  ERR_CONNECTION_LOST,
  ERR_HASS_HOST_REQUIRED,
  ERR_INVALID_AUTH,
  ERR_INVALID_AUTH_CALLBACK,
  ERR_INVALID_HTTPS_TO_HTTP,
  subscribeEntities,
  type Auth,
  type Connection,
} from "home-assistant-js-websocket";
import type {
  CallServiceParams,
  CameraCapabilities,
  ConnectionStatus,
  HaClientAdapter,
  HaEntityState,
} from "../contracts";

export type LiveHaConnectionEvent = "ready" | "disconnected" | "reconnect-error";

export type LiveHaConnectionListener = (conn: LiveHaConnection, eventData?: unknown) => void;

export interface LiveHaConnection {
  addEventListener(eventType: LiveHaConnectionEvent, callback: LiveHaConnectionListener): void;
  removeEventListener(eventType: LiveHaConnectionEvent, callback: LiveHaConnectionListener): void;
  close(): void;
  sendMessagePromise<Result>(message: { type: string; [key: string]: unknown }): Promise<Result>;
}

export interface LiveHaTransport<
  TAuth = Auth,
  TConn extends LiveHaConnection = Connection,
> {
  createLongLivedTokenAuth(hassUrl: string, token: string): TAuth;
  createConnection(options: { auth: TAuth }): Promise<TConn>;
  subscribeEntities(
    conn: TConn,
    onChange: (states: Record<string, HaEntityState>) => void,
  ): () => void;
  callService(
    conn: TConn,
    domain: string,
    service: string,
    serviceData?: Record<string, unknown>,
    target?: CallServiceParams["target"],
  ): Promise<unknown>;
}

export interface LiveHaClientOptions<
  TAuth = Auth,
  TConn extends LiveHaConnection = Connection,
> {
  hassUrl: string;
  token: string;
  transport?: LiveHaTransport<TAuth, TConn>;
}

const DEFAULT_LIVE_HA_TRANSPORT: LiveHaTransport<Auth, Connection> = {
  createLongLivedTokenAuth,
  createConnection: (options) => createConnection(options),
  subscribeEntities: (conn, onChange) =>
    subscribeEntities(conn, (states) => {
      onChange(states);
    }),
  callService: (conn, domain, service, serviceData, target) =>
    callService(conn, domain, service, serviceData, target),
};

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

function normalizeHaError(err: unknown): Error {
  if (err instanceof Error) {
    return err;
  }
  if (
    typeof err === "object" &&
    err !== null &&
    "message" in err &&
    typeof (err as { message: unknown }).message === "string"
  ) {
    return new Error((err as { message: string }).message);
  }
  switch (err) {
    case ERR_CANNOT_CONNECT:
      return new Error("Cannot connect to Home Assistant WebSocket");
    case ERR_INVALID_AUTH:
      return new Error("Invalid Home Assistant access token");
    case ERR_CONNECTION_LOST:
      return new Error("Home Assistant WebSocket connection lost");
    case ERR_HASS_HOST_REQUIRED:
      return new Error("Home Assistant URL is required");
    case ERR_INVALID_HTTPS_TO_HTTP:
      return new Error("Cannot connect from HTTPS dashboard to HTTP Home Assistant URL");
    case ERR_INVALID_AUTH_CALLBACK:
      return new Error("Invalid Home Assistant authentication callback");
    default:
      return new Error(typeof err === "string" ? err : `Home Assistant error: ${String(err)}`);
  }
}

/**
 * Live Home Assistant WebSocket adapter backed by home-assistant-js-websocket.
 */
export class LiveHaClient<
  TAuth = Auth,
  TConn extends LiveHaConnection = Connection,
> implements HaClientAdapter
{
  private readonly hassUrl: string;
  private readonly token: string;
  private readonly transport: LiveHaTransport<TAuth, TConn>;

  private status: ConnectionStatus = "disconnected";
  private conn: TConn | null = null;
  private connectEpoch = 0;
  private connectPromise: Promise<void> | null = null;
  private unsubEntities: (() => void) | null = null;
  private attachedListeners: {
    conn: TConn;
    onDisconnected: LiveHaConnectionListener;
    onReady: LiveHaConnectionListener;
    onReconnectError: LiveHaConnectionListener;
  } | null = null;

  private entities: Record<string, HaEntityState> = {};
  private entityListeners = new Set<(states: Record<string, HaEntityState>) => void>();
  private connectionListeners = new Set<(status: ConnectionStatus) => void>();

  constructor(options: LiveHaClientOptions<TAuth, TConn>) {
    this.hassUrl = options.hassUrl.trim().replace(/\/+$/, "");
    this.token = options.token;
    this.transport =
      options.transport ??
      (DEFAULT_LIVE_HA_TRANSPORT as unknown as LiveHaTransport<TAuth, TConn>);
  }

  async connect(): Promise<void> {
    if (this.status === "connected" && this.conn) {
      return;
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }

    const epoch = ++this.connectEpoch;
    this.emitConnectionStatus("connecting");

    const promise = this.performConnect(epoch).finally(() => {
      if (this.connectPromise === promise) {
        this.connectPromise = null;
      }
    });
    this.connectPromise = promise;
    return promise;
  }

  async disconnect(): Promise<void> {
    this.connectEpoch += 1;
    this.connectPromise = null;
    this.teardownConnection();
    this.entities = {};
    this.emitConnectionStatus("disconnected");
  }

  getConnectionStatus(): ConnectionStatus {
    return this.status;
  }

  subscribeEntities(cb: (states: Record<string, HaEntityState>) => void): () => void {
    this.entityListeners.add(cb);
    if (this.status === "connected") {
      cb(cloneStates(this.entities));
    }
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
    if (!this.conn || this.status !== "connected") {
      throw new Error("Home Assistant client is not connected");
    }

    try {
      await this.transport.callService(
        this.conn,
        params.domain,
        params.service,
        params.serviceData,
        params.target,
      );
    } catch (err) {
      throw normalizeHaError(err);
    }
  }

  async getCameraCapabilities(entityId: string): Promise<CameraCapabilities> {
    const entity = this.entities[entityId];
    const entityPicture = entity?.attributes?.entity_picture;
    const rawUrl =
      typeof entityPicture === "string" && entityPicture.trim().length > 0
        ? entityPicture.trim()
        : `/api/camera_proxy/${encodeURIComponent(entityId)}`;

    const snapshotUrl =
      /^(?:https?:|data:|blob:)/i.test(rawUrl) || !this.hassUrl
        ? rawUrl
        : `${this.hassUrl}${rawUrl.startsWith("/") ? rawUrl : `/${rawUrl}`}`;

    return {
      snapshotUrl,
      streamTypes: ["snapshot"],
    };
  }

  async signPath(path: string, expiresSeconds?: number): Promise<string> {
    if (!this.conn || this.status !== "connected") {
      throw new Error("Home Assistant client is not connected");
    }

    const message: { type: string; path: string; expires?: number } = {
      type: "auth/sign_path",
      path,
    };
    if (expiresSeconds !== undefined) {
      message.expires = expiresSeconds;
    }

    try {
      const result = await this.conn.sendMessagePromise<{ path: string }>(message);
      if (!result || typeof result.path !== "string") {
        throw new Error("Home Assistant auth/sign_path returned an invalid response");
      }
      return result.path;
    } catch (err) {
      throw normalizeHaError(err);
    }
  }

  private async performConnect(epoch: number): Promise<void> {
    let createdConn: TConn | null = null;
    try {
      const auth = this.transport.createLongLivedTokenAuth(this.hassUrl, this.token);
      createdConn = await this.transport.createConnection({ auth });

      if (epoch !== this.connectEpoch) {
        createdConn.close();
        return;
      }

      this.teardownConnection();
      this.conn = createdConn;
      this.attachConnectionListeners(createdConn, epoch);
      this.resubscribeEntities(createdConn, epoch);

      if (epoch === this.connectEpoch) {
        this.emitConnectionStatus("connected");
      }
    } catch (err) {
      if (epoch === this.connectEpoch) {
        this.teardownConnection();
        if (createdConn && this.conn !== createdConn) {
          try {
            createdConn.close();
          } catch {
            // Ignore close errors during failed startup cleanup.
          }
        }
        this.entities = {};
        this.emitConnectionStatus("error");
      } else if (createdConn) {
        try {
          createdConn.close();
        } catch {
          // Ignore close errors for superseded connections.
        }
      }
      throw normalizeHaError(err);
    }
  }

  private attachConnectionListeners(conn: TConn, epoch: number): void {
    const onDisconnected: LiveHaConnectionListener = () => {
      if (this.conn !== conn || epoch !== this.connectEpoch) {
        return;
      }
      this.emitConnectionStatus("reconnecting");
    };

    const onReady: LiveHaConnectionListener = () => {
      if (this.conn !== conn || epoch !== this.connectEpoch) {
        return;
      }
      this.resubscribeEntities(conn, epoch);
      this.emitConnectionStatus("connected");
    };

    const onReconnectError: LiveHaConnectionListener = () => {
      if (this.conn !== conn || epoch !== this.connectEpoch) {
        return;
      }
      this.emitConnectionStatus("error");
    };

    conn.addEventListener("disconnected", onDisconnected);
    conn.addEventListener("ready", onReady);
    conn.addEventListener("reconnect-error", onReconnectError);

    this.attachedListeners = {
      conn,
      onDisconnected,
      onReady,
      onReconnectError,
    };
  }

  private resubscribeEntities(conn: TConn, epoch: number): void {
    if (this.unsubEntities) {
      this.unsubEntities();
      this.unsubEntities = null;
    }

    let active = true;
    const rawUnsub = this.transport.subscribeEntities(conn, (states) => {
      if (!active || this.conn !== conn || epoch !== this.connectEpoch) {
        return;
      }
      this.entities = cloneStates(states);
      this.notifyEntities();
    });

    this.unsubEntities = () => {
      active = false;
      rawUnsub();
    };
  }

  private teardownConnection(): void {
    if (this.unsubEntities) {
      this.unsubEntities();
      this.unsubEntities = null;
    }

    if (this.attachedListeners) {
      const { conn, onDisconnected, onReady, onReconnectError } = this.attachedListeners;
      conn.removeEventListener("disconnected", onDisconnected);
      conn.removeEventListener("ready", onReady);
      conn.removeEventListener("reconnect-error", onReconnectError);
      this.attachedListeners = null;
    }

    if (this.conn) {
      const activeConn = this.conn;
      this.conn = null;
      activeConn.close();
    }
  }

  private notifyEntities(): void {
    const snapshot = cloneStates(this.entities);
    for (const listener of this.entityListeners) {
      listener(snapshot);
    }
  }

  private emitConnectionStatus(status: ConnectionStatus): void {
    this.status = status;
    for (const listener of this.connectionListeners) {
      listener(status);
    }
  }
}
