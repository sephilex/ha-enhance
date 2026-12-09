export type ConnectionStatus =
  | "disconnected"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "error";

export interface HaEntityState {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown>;
  last_changed?: string;
  last_updated?: string;
}

export interface CallServiceParams {
  domain: string;
  service: string;
  serviceData?: Record<string, unknown>;
  target?: {
    entity_id?: string | string[];
  };
}

export type CameraStreamType = "webrtc" | "hls" | "mjpeg" | "snapshot";

export interface CameraCapabilities {
  snapshotUrl: string;
  streamTypes: Array<CameraStreamType>;
  getStreamUrl?: (type: string) => Promise<string>;
  negotiateWebRtc?: (
    offerSdp: string,
    signal?: AbortSignal,
  ) => Promise<{ answerSdp: string }>;
  snapshotRefreshMs?: number;
}

/**
 * Top-level abstraction over Home Assistant transport (WebSocket, REST, or in-memory Fake).
 */
export interface HaClientAdapter {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  getConnectionStatus(): ConnectionStatus;
  subscribeEntities(cb: (states: Record<string, HaEntityState>) => void): () => void;
  subscribeConnection(cb: (status: ConnectionStatus) => void): () => void;
  callService(params: CallServiceParams): Promise<void>;
  getCameraCapabilities(entityId: string): Promise<CameraCapabilities>;
  signPath?(path: string, expiresSeconds?: number): Promise<string>;
}
