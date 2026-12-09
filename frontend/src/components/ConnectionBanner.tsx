import type { ConnectionStatus } from "../contracts";
import { useDashboardStore } from "../state/DashboardContext";
import styles from "./ConnectionBanner.module.css";

function getConnectionMessage(status: Exclude<ConnectionStatus, "connected">): string {
  switch (status) {
    case "connecting":
      return "Connecting to Home Assistant…";
    case "error":
      return "Home Assistant connection error — check network or authentication.";
    case "disconnected":
      return "Disconnected from Home Assistant.";
    case "reconnecting":
      return "Connection lost — reconnecting to Home Assistant…";
  }
}

/**
 * Non-blocking status overlay surfaced whenever Home Assistant WebSocket is not connected.
 * Keeps the ARIA live region mounted continuously so screen readers announce transitions reliably.
 */
export function ConnectionBanner() {
  const connectionStatus = useDashboardStore((s) => s.connectionStatus);
  const isError = connectionStatus === "error";
  const isAnimated = connectionStatus === "connecting" || connectionStatus === "reconnecting";

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Connection status"
      data-connection-status={connectionStatus}
      className={styles.bannerRegion}
    >
      {connectionStatus !== "connected" && (
        <div className={`${styles.banner} ${isError ? styles.bannerError : ""}`}>
          <span
            aria-hidden="true"
            className={`${styles.indicator} ${isError ? styles.indicatorError : ""} ${
              isAnimated ? styles.indicatorPulse : ""
            }`}
          />
          <span>{getConnectionMessage(connectionStatus)}</span>
        </div>
      )}
    </div>
  );
}
