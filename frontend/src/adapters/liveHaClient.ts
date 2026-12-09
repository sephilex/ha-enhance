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
  getAuth,
  subscribeEntities,
  type Auth,
  type AuthData,
  type Connection,
  type getAuthOptions,
} from "home-assistant-js-websocket";
import type {
  CallServiceParams,
  CameraCapabilities,
  CameraStreamType,
  ConnectionStatus,
  HaClientAdapter,
  HaEntityState,
} from "../contracts";

export const HA_ENHANCE_OAUTH_STORAGE_KEY = "ha_enhance_oauth_tokens";
const CAMERA_ENTITY_FEATURE_STREAM = 2;

export type LiveHaAuthMode = "token" | "oauth";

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
  getAuth?: (options: getAuthOptions) => Promise<TAuth>;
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
  token?: string;
  authMode?: LiveHaAuthMode;
  storage?: Storage | null;
  redirectUrl?: string;
  clientId?: string | null;
  transport?: LiveHaTransport<TAuth, TConn>;
}

const DEFAULT_LIVE_HA_TRANSPORT: LiveHaTransport<Auth, Connection> = {
  createLongLivedTokenAuth,
  getAuth,
  createConnection: (options) => createConnection(options),
  subscribeEntities: (conn, onChange) =>
    subscribeEntities(conn, (states) => {
      onChange(states);
    }),
  callService: (conn, domain, service, serviceData, target) =>
    callService(conn, domain, service, serviceData, target),
};

interface OAuthAuthLike {
  accessToken: string;
  expired?: boolean;
  refreshAccessToken?: () => Promise<void>;
}

function resolveDefaultStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

function isValidAuthData(value: unknown): value is AuthData {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.access_token === "string" &&
    candidate.access_token.length > 0 &&
    typeof candidate.refresh_token === "string" &&
    candidate.refresh_token.length > 0 &&
    typeof candidate.hassUrl === "string" &&
    candidate.hassUrl.length > 0 &&
    typeof candidate.expires === "number" &&
    Number.isFinite(candidate.expires) &&
    (candidate.clientId === undefined ||
      candidate.clientId === null ||
      typeof candidate.clientId === "string")
  );
}

function isInvalidAuthError(err: unknown): boolean {
  if (err === ERR_INVALID_AUTH || err === ERR_INVALID_AUTH_CALLBACK) {
    return true;
  }
  if (typeof err === "object" && err !== null) {
    const record = err as Record<string, unknown>;
    if (record.code === ERR_INVALID_AUTH || record.code === ERR_INVALID_AUTH_CALLBACK) {
      return true;
    }
    if (record.error === ERR_INVALID_AUTH || record.error === ERR_INVALID_AUTH_CALLBACK) {
      return true;
    }
  }
  return false;
}

function stripOAuthCallbackParams(): void {
  try {
    if (typeof window === "undefined" || !window.location?.search) {
      return;
    }
    const params = new URLSearchParams(window.location.search);
    if (params.get("auth_callback") !== "1") {
      return;
    }
    params.delete("auth_callback");
    params.delete("code");
    params.delete("state");
    const nextSearch = params.toString();
    const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}${window.location.hash ?? ""}`;
    window.history?.replaceState?.(window.history.state, "", nextUrl);
  } catch {
    // Ignore history API errors in restricted environments.
  }
}

function appendQueryToken(rawUrl: string, accessToken: string): string {
  if (!accessToken || /^(?:data:|blob:)/i.test(rawUrl)) {
    return rawUrl;
  }
  const hashIndex = rawUrl.indexOf("#");
  const beforeHash = hashIndex >= 0 ? rawUrl.slice(0, hashIndex) : rawUrl;
  const hash = hashIndex >= 0 ? rawUrl.slice(hashIndex) : "";
  if (/[?&]token=/i.test(beforeHash)) {
    return rawUrl;
  }
  const separator = beforeHash.includes("?") ? "&" : "?";
  return `${beforeHash}${separator}token=${encodeURIComponent(accessToken)}${hash}`;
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
  private readonly authMode: LiveHaAuthMode;
  private readonly customStorage: Storage | null | undefined;
  private readonly redirectUrl: string | undefined;
  private readonly clientId: string | null | undefined;
  private readonly transport: LiveHaTransport<TAuth, TConn>;

  private status: ConnectionStatus = "disconnected";
  private conn: TConn | null = null;
  private connectEpoch = 0;
  private connectPromise: Promise<void> | null = null;
  private oauthAuth: TAuth | null = null;
  private oauthAuthPromise: Promise<TAuth> | null = null;
  private oauthRefreshPromise: Promise<void> | null = null;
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
    this.authMode = options.authMode ?? "token";
    this.token = options.token ?? "";
    this.customStorage = options.storage;
    this.redirectUrl = options.redirectUrl;
    this.clientId = options.clientId;
    this.transport =
      options.transport ??
      (DEFAULT_LIVE_HA_TRANSPORT as unknown as LiveHaTransport<TAuth, TConn>);
  }

  async getAccessToken(options?: { forceRefresh?: boolean }): Promise<string> {
    if (this.authMode === "token") {
      return this.token;
    }

    let auth = await this.resolveOAuthAuth();
    let oauthLike = auth as unknown as OAuthAuthLike;

    const shouldRefresh =
      (options?.forceRefresh === true || oauthLike.expired === true) &&
      typeof oauthLike.refreshAccessToken === "function";

    if (shouldRefresh) {
      if (!this.oauthRefreshPromise) {
        this.oauthRefreshPromise = oauthLike.refreshAccessToken!().finally(() => {
          this.oauthRefreshPromise = null;
        });
      }

      try {
        await this.oauthRefreshPromise;
      } catch (err) {
        if (isInvalidAuthError(err)) {
          this.saveTokens(null);
          this.oauthAuth = null;
          auth = await this.resolveOAuthAuth();
          oauthLike = auth as unknown as OAuthAuthLike;
        } else {
          throw normalizeHaError(err);
        }
      }
    }

    if (typeof oauthLike.accessToken !== "string" || oauthLike.accessToken.length === 0) {
      throw new Error("Home Assistant OAuth authentication did not return an access token");
    }

    return oauthLike.accessToken;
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
    const conn = this.requireConnectedConn();

    try {
      await this.transport.callService(
        conn,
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
    const attrs = entity?.attributes;
    const entityPicture = attrs?.entity_picture;
    const rawSnapshotUrl =
      typeof entityPicture === "string" && entityPicture.trim().length > 0
        ? entityPicture.trim()
        : `/api/camera_proxy/${encodeURIComponent(entityId)}`;

    const rawAccessToken = attrs?.access_token;
    const accessToken =
      typeof rawAccessToken === "string" && rawAccessToken.trim().length > 0
        ? rawAccessToken.trim()
        : "";

    const snapshotUrl = this.resolveUrl(
      accessToken ? appendQueryToken(rawSnapshotUrl, accessToken) : rawSnapshotUrl,
    );

    const supportedFeatures = attrs?.supported_features;
    const rawStreamType = attrs?.frontend_stream_type;
    const frontendStreamType =
      typeof rawStreamType === "string" ? rawStreamType.trim().toLowerCase() : "";
    const connected = this.isConnected();

    const supportsWebRtc = frontendStreamType === "webrtc" && connected;
    const supportsHls =
      (typeof supportedFeatures === "number" &&
        Number.isFinite(supportedFeatures) &&
        (supportedFeatures & CAMERA_ENTITY_FEATURE_STREAM) !== 0) ||
      frontendStreamType === "hls";
    const supportsMjpeg =
      accessToken.length > 0 || ((supportsHls || supportsWebRtc) && connected);

    if (!supportsWebRtc && !supportsHls && !supportsMjpeg) {
      return {
        snapshotUrl,
        streamTypes: ["snapshot"],
      };
    }

    const streamTypes: CameraStreamType[] = [];
    if (supportsWebRtc) {
      streamTypes.push("webrtc");
    }
    if (supportsHls) {
      streamTypes.push("hls");
    }
    if (supportsMjpeg) {
      streamTypes.push("mjpeg");
    }
    streamTypes.push("snapshot");

    const getStreamUrl = async (type: string): Promise<string> => {
      if (type === "snapshot") {
        return snapshotUrl;
      }
      if (type === "mjpeg") {
        const basePath = `/api/camera_proxy_stream/${encodeURIComponent(entityId)}`;
        if (accessToken) {
          return this.resolveUrl(appendQueryToken(basePath, accessToken));
        }
        const signedPath = await this.signPath(basePath);
        return this.resolveUrl(signedPath);
      }
      if (type === "hls") {
        const conn = this.requireConnectedConn();
        try {
          const result = await conn.sendMessagePromise<{ url?: unknown }>({
            type: "camera/stream",
            entity_id: entityId,
            format: "hls",
          });
          if (!result || typeof result.url !== "string" || result.url.trim().length === 0) {
            throw new Error("Home Assistant camera/stream returned an invalid response");
          }
          return this.resolveUrl(result.url);
        } catch (err) {
          throw normalizeHaError(err);
        }
      }
      throw new Error(`Unsupported camera stream type: ${type}`);
    };

    const capabilities: CameraCapabilities = {
      snapshotUrl,
      streamTypes,
      getStreamUrl,
    };

    if (supportsWebRtc) {
      capabilities.negotiateWebRtc = async (
        offerSdp: string,
        signal?: AbortSignal,
      ): Promise<{ answerSdp: string }> => {
        if (signal?.aborted) {
          throw new Error("WebRTC negotiation aborted");
        }
        const conn = this.requireConnectedConn();
        try {
          const result = await conn.sendMessagePromise<{
            answer?: unknown;
            answerSdp?: unknown;
            sdp?: unknown;
          }>({
            type: "camera/webrtc/offer",
            entity_id: entityId,
            offer: offerSdp,
          });
          if (signal?.aborted) {
            throw new Error("WebRTC negotiation aborted");
          }
          const candidate =
            typeof result?.answer === "string"
              ? result.answer
              : typeof result?.answerSdp === "string"
                ? result.answerSdp
                : typeof result?.sdp === "string"
                  ? result.sdp
                  : "";
          if (!candidate.trim()) {
            throw new Error("Home Assistant camera/webrtc/offer returned an invalid response");
          }
          return { answerSdp: candidate };
        } catch (err) {
          throw normalizeHaError(err);
        }
      };
    }

    return capabilities;
  }

  async signPath(path: string, expiresSeconds?: number): Promise<string> {
    const conn = this.requireConnectedConn();

    const message: { type: string; path: string; expires?: number } = {
      type: "auth/sign_path",
      path,
    };
    if (expiresSeconds !== undefined) {
      message.expires = expiresSeconds;
    }

    try {
      const result = await conn.sendMessagePromise<{ path: string }>(message);
      if (!result || typeof result.path !== "string") {
        throw new Error("Home Assistant auth/sign_path returned an invalid response");
      }
      return result.path;
    } catch (err) {
      throw normalizeHaError(err);
    }
  }

  private isConnected(): boolean {
    return Boolean(this.conn && this.status === "connected");
  }

  private requireConnectedConn(): TConn {
    if (!this.conn || this.status !== "connected") {
      throw new Error("Home Assistant client is not connected");
    }
    return this.conn;
  }

  private resolveUrl(rawUrl: string): string {
    const trimmed = rawUrl.trim();
    if (!trimmed) {
      return "";
    }
    if (/^(?:https?:|data:|blob:)/i.test(trimmed) || !this.hassUrl) {
      return trimmed;
    }
    return `${this.hassUrl}${trimmed.startsWith("/") ? trimmed : `/${trimmed}`}`;
  }

  private getStorage(): Storage | null {
    if (this.customStorage !== undefined) {
      return this.customStorage;
    }
    return resolveDefaultStorage();
  }

  private saveTokens(data: AuthData | null): void {
    try {
      const storage = this.getStorage();
      if (!storage) {
        return;
      }
      if (data === null) {
        storage.removeItem(HA_ENHANCE_OAUTH_STORAGE_KEY);
      } else {
        storage.setItem(HA_ENHANCE_OAUTH_STORAGE_KEY, JSON.stringify(data));
      }
    } catch {
      // Ignore storage errors (e.g., SecurityError or QuotaExceededError).
    }
  }

  private loadTokens(): AuthData | null {
    try {
      const storage = this.getStorage();
      if (!storage) {
        return null;
      }
      const raw = storage.getItem(HA_ENHANCE_OAUTH_STORAGE_KEY);
      if (!raw) {
        return null;
      }
      const parsed: unknown = JSON.parse(raw);
      return isValidAuthData(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  private async resolveOAuthAuth(): Promise<TAuth> {
    if (this.oauthAuth) {
      return this.oauthAuth;
    }
    if (this.oauthAuthPromise) {
      return this.oauthAuthPromise;
    }

    const getAuthFn =
      this.transport.getAuth ??
      (getAuth as unknown as (options: getAuthOptions) => Promise<TAuth>);

    const promise = (async () => {
      try {
        const auth = await getAuthFn({
          hassUrl: this.hassUrl,
          ...(this.clientId !== undefined ? { clientId: this.clientId } : {}),
          ...(this.redirectUrl ? { redirectUrl: this.redirectUrl } : {}),
          saveTokens: (data) => this.saveTokens(data),
          loadTokens: async () => this.loadTokens(),
        });
        this.oauthAuth = auth;
        return auth;
      } catch (err) {
        if (isInvalidAuthError(err)) {
          this.saveTokens(null);
          this.oauthAuth = null;
        }
        throw normalizeHaError(err);
      } finally {
        stripOAuthCallbackParams();
      }
    })().finally(() => {
      if (this.oauthAuthPromise === promise) {
        this.oauthAuthPromise = null;
      }
    });

    this.oauthAuthPromise = promise;
    return promise;
  }

  private async performConnect(epoch: number): Promise<void> {
    let createdConn: TConn | null = null;
    try {
      const auth =
        this.authMode === "oauth"
          ? await this.resolveOAuthAuth()
          : this.transport.createLongLivedTokenAuth(this.hassUrl, this.token);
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
      if (this.authMode === "oauth" && isInvalidAuthError(err)) {
        this.saveTokens(null);
        this.oauthAuth = null;
      }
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

    const onReconnectError: LiveHaConnectionListener = (_conn, eventData) => {
      if (this.conn !== conn || epoch !== this.connectEpoch) {
        return;
      }
      if (this.authMode === "oauth" && isInvalidAuthError(eventData)) {
        this.saveTokens(null);
        this.oauthAuth = null;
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
