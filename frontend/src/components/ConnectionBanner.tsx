import type { ConnectionStatus } from "../contracts";
import { useDashboardStore } from "../state/DashboardContext";
import styles from "./ConnectionBanner.module.css";

function getConnectionMessage(status: Exclude<ConnectionStatus, "connected">): string {
  switch (status) {
    case "connecting":
      return "Connecting to Home Assistant…";
    case "error":
      return "Home Assistant connection error — retrying automatically…";
    case "disconnected":
    case "reconnecting":
      return "Connection lost — reconnecting to Home Assistant…";
  }
}

/**
 * Non-blocking status overlay surfaced whenever Home Assistant WebSocket is not connected.
 */
export function ConnectionBanner() {
  const connectionStatus = useDashboardStore((s) => s.connectionStatus);

  if (connectionStatus === "connected") {
    return null;
  }

  const isError = connectionStatus === "error";
  const isAnimated = connectionStatus === "connecting" || connectionStatus === "reconnecting";

  return (
    <div className={styles.bannerRegion}>
      <div
        role="status"
        aria-live="polite"
        aria-label="Connection status"
        data-connection-status={connectionStatus}
        className={`${styles.banner} ${isError ? styles.bannerError : ""}`}
      >
        <span
          aria-hidden="true"
          className={`${styles.indicator} ${isError ? styles.indicatorError : ""} ${
            isAnimated ? styles.indicatorPulse : ""
          }`}
        />
        <span>{getConnectionMessage(connectionStatus)}</span>
      </div>
    </div>
  );
}
