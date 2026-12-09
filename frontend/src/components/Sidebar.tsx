import type { ConnectionStatus, HaEntityState } from "../contracts";
import type { SummaryWidget } from "../schema/dashboardConfig";
import { useDashboardStore } from "../state/DashboardContext";
import styles from "./Sidebar.module.css";

function formatConnectionLabel(status: ConnectionStatus): string {
  switch (status) {
    case "connected":
      return "Connected";
    case "connecting":
      return "Connecting";
    case "reconnecting":
      return "Reconnecting";
    case "error":
      return "Error";
    case "disconnected":
      return "Disconnected";
  }
}

function getStatusDotClass(status: ConnectionStatus): string {
  if (status === "connected") return styles.statusDotConnected;
  if (status === "reconnecting" || status === "connecting") return styles.statusDotWarning;
  if (status === "error") return styles.statusDotDanger;
  return "";
}

function formatSummaryValue(widget: SummaryWidget, entityState: HaEntityState | undefined): string {
  if (!entityState) {
    return "—";
  }
  if (widget.kind === "climate" && typeof entityState.attributes.current_temperature === "number") {
    return `${entityState.attributes.current_temperature}${widget.unit ?? ""}`;
  }
  return widget.unit ? `${entityState.state}${widget.unit}` : entityState.state;
}

export function Sidebar() {
  const config = useDashboardStore((s) => s.config);
  const activeFloorId = useDashboardStore((s) => s.activeFloorId);
  const connectionStatus = useDashboardStore((s) => s.connectionStatus);
  const entities = useDashboardStore((s) => s.entities);
  const pendingEntityIds = useDashboardStore((s) => s.pendingEntityIds);
  const setActiveFloor = useDashboardStore((s) => s.setActiveFloor);
  const toggleLight = useDashboardStore((s) => s.toggleLight);
  const toggleSwitch = useDashboardStore((s) => s.toggleSwitch);
  const openEntityControl = useDashboardStore((s) => s.openEntityControl);

  if (!config) {
    return null;
  }

  const floors = [...config.floors].sort((a, b) => a.order - b.order);
  const activeFloor = floors.find((floor) => floor.id === activeFloorId) ?? floors[0] ?? null;
  const floorEntities = activeFloor
    ? config.entities.filter((entity) => entity.floorId === activeFloor.id)
    : [];

  return (
    <aside className={styles.sidebar}>
      <div className={styles.brandBlock}>
        <h1 className={styles.title}>{config.dashboard.title}</h1>
        <div className={styles.statusRow} role="status">
          <span
            aria-hidden="true"
            className={`${styles.statusDot} ${getStatusDotClass(connectionStatus)}`}
          />
          <span>{formatConnectionLabel(connectionStatus)}</span>
        </div>
      </div>

      <nav aria-label="Floors">
        <h2 className={styles.sectionHeading}>Floors</h2>
        <ul className={styles.floorList}>
          {floors.map((floor, index) => {
            const isActive = floor.id === activeFloor?.id;
            return (
              <li key={floor.id}>
                <button
                  type="button"
                  className={`${styles.floorButton} ${isActive ? styles.floorButtonActive : ""}`}
                  aria-current={isActive ? "page" : undefined}
                  onClick={() => setActiveFloor(floor.id)}
                >
                  <span>{floor.name}</span>
                  <span aria-hidden="true" className={styles.floorOrder}>
                    {String(index + 1).padStart(2, "0")}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </nav>

      {config.summaryWidgets && config.summaryWidgets.length > 0 && (
        <div>
          <h2 className={styles.sectionHeading}>Overview</h2>
          <ul className={styles.widgetList}>
            {config.summaryWidgets.map((widget) => (
              <li key={widget.id}>
                <button
                  type="button"
                  className={styles.widgetButton}
                  onClick={() => openEntityControl(widget.entityId)}
                >
                  <span>
                    {widget.label}
                    <span className="visually-hidden"> summary</span>
                  </span>
                  <span className={styles.widgetValue}>
                    {" "}
                    {formatSummaryValue(widget, entities[widget.entityId])}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {activeFloor && (
        <div>
          <h2 className={styles.sectionHeading}>{activeFloor.name} Devices</h2>
          <ul className={styles.deviceList}>
            {floorEntities.map((entity) => {
              const haState = entities[entity.entityId];
              const isToggleable = entity.kind === "light" || entity.kind === "switch";
              const isOn = haState?.state === "on";
              const isPending = Boolean(pendingEntityIds[entity.entityId]);

              return (
                <li key={entity.id} className={styles.deviceItem}>
                  <span className={styles.deviceName}>{entity.label}</span>
                  <div className={styles.deviceActions}>
                    {isToggleable && (
                      <button
                        type="button"
                        aria-pressed={isOn}
                        aria-busy={isPending}
                        className={`${styles.actionButton} ${isOn ? styles.actionButtonPressed : ""}`}
                        onClick={() =>
                          void (entity.kind === "switch"
                            ? toggleSwitch(entity.entityId)
                            : toggleLight(entity.entityId))
                        }
                      >
                        {isOn ? "On" : "Off"}{" "}
                        <span className="visually-hidden">toggle {entity.label}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className={styles.actionButton}
                      onClick={() => openEntityControl(entity.entityId)}
                    >
                      Control{" "}
                      <span className="visually-hidden">{entity.label}</span>
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </aside>
  );
}
