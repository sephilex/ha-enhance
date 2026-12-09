import type { ReactNode } from "react";
import type { ConnectionStatus, HaEntityState } from "../contracts";
import { getEntityHealthStatus } from "../diagnostics/missingEntities";
import { getDiagnosticsMessages } from "../i18n/messages";
import type {
  DashboardConfig,
  EntityBinding,
  FloorConfig,
  SummaryWidget,
} from "../schema/dashboardConfig";
import { useDashboardStore } from "../state/DashboardContext";
import { FloorEnvironmentSummary, hasVisibleFloorEnvironment } from "./FloorEnvironmentSummary";
import { LightSummaryControls } from "./LightSummaryControls";
import topBarStyles from "./PortraitTopBar.module.css";
import { QuickControlTiles } from "./QuickControlTiles";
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

export interface ActiveFloorState {
  floors: FloorConfig[];
  activeFloor: FloorConfig | null;
  floorEntities: EntityBinding[];
}

/**
 * Resolve sorted floors, active floor, and active floor entity bindings from dashboard config.
 */
export function resolveActiveFloorState(
  config: DashboardConfig | null,
  activeFloorId: string | null,
): ActiveFloorState {
  if (!config) {
    return { floors: [], activeFloor: null, floorEntities: [] };
  }
  const floors = [...config.floors].sort((a, b) => a.order - b.order);
  const activeFloor = floors.find((floor) => floor.id === activeFloorId) ?? floors[0] ?? null;
  const floorEntities = activeFloor
    ? config.entities.filter((entity) => entity.floorId === activeFloor.id)
    : [];
  return { floors, activeFloor, floorEntities };
}

export interface ConnectionStatusPillProps {
  className?: string;
}

/**
 * Compact connection indicator pill without conflicting with ConnectionBanner's ARIA label.
 */
export function ConnectionStatusPill({ className }: ConnectionStatusPillProps) {
  const connectionStatus = useDashboardStore((s) => s.connectionStatus);

  return (
    <div
      className={className ? `${styles.statusRow} ${className}` : styles.statusRow}
      role="status"
    >
      <span
        aria-hidden="true"
        className={`${styles.statusDot} ${getStatusDotClass(connectionStatus)}`}
      />
      <span>{formatConnectionLabel(connectionStatus)}</span>
    </div>
  );
}

export interface FloorSwitcherProps {
  variant: "sidebar" | "pills";
}

/**
 * Floor navigation landmark shared across landscape sidebar and portrait pill bar.
 */
export function FloorSwitcher({ variant }: FloorSwitcherProps) {
  const config = useDashboardStore((s) => s.config);
  const activeFloorId = useDashboardStore((s) => s.activeFloorId);
  const setActiveFloor = useDashboardStore((s) => s.setActiveFloor);

  if (!config) {
    return null;
  }

  const { floors, activeFloor } = resolveActiveFloorState(config, activeFloorId);
  const isPills = variant === "pills";
  const listClass = isPills ? topBarStyles.floorPillList : styles.floorList;
  const buttonClass = isPills ? topBarStyles.floorPillButton : styles.floorButton;
  const activeButtonClass = isPills
    ? topBarStyles.floorPillButtonActive
    : styles.floorButtonActive;

  return (
    <nav aria-label="Floors">
      {!isPills && <h2 className={styles.sectionHeading}>Floors</h2>}
      <ul className={listClass}>
        {floors.map((floor, index) => {
          const isActive = floor.id === activeFloor?.id;
          return (
            <li key={floor.id}>
              <button
                type="button"
                className={isActive ? `${buttonClass} ${activeButtonClass}` : buttonClass}
                aria-current={isActive ? "page" : undefined}
                onClick={() => setActiveFloor(floor.id)}
              >
                <span>{floor.name}</span>
                {!isPills && (
                  <span aria-hidden="true" className={styles.floorOrder}>
                    {String(index + 1).padStart(2, "0")}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

export interface SummarySlotProps {
  extra?: ReactNode;
}

/**
 * Dashboard summary widget list plus optional injected summary extension slot.
 */
export function SummarySlot({ extra }: SummarySlotProps) {
  const config = useDashboardStore((s) => s.config);
  const activeFloorId = useDashboardStore((s) => s.activeFloorId);
  const entities = useDashboardStore((s) => s.entities);
  const confirmedEntities = useDashboardStore((s) => s.confirmedEntities);
  const hasEntitySnapshot = useDashboardStore((s) => s.hasEntitySnapshot);
  const locale = useDashboardStore((s) => s.locale);
  const openEntityControl = useDashboardStore((s) => s.openEntityControl);
  const diagMessages = getDiagnosticsMessages(locale);

  const { activeFloor } = resolveActiveFloorState(config, activeFloorId);
  const widgets = config?.summaryWidgets ?? [];
  const hasEnvironment = hasVisibleFloorEnvironment(activeFloor?.environment, entities);
  if (widgets.length === 0 && !hasEnvironment && !extra) {
    return null;
  }

  return (
    <div className={styles.sectionStack}>
      <h2 className={styles.sectionHeading}>Overview</h2>
      {widgets.length > 0 && (
        <ul className={styles.widgetList}>
          {widgets.map((widget) => {
            const health = getEntityHealthStatus(
              widget.entityId,
              confirmedEntities,
              hasEntitySnapshot,
            );
            return (
              <li key={widget.id}>
                <button
                  type="button"
                  data-entity-health={health}
                  className={styles.widgetButton}
                  onClick={() => openEntityControl(widget.entityId)}
                >
                  <span>
                    {widget.label}
                    <span className="visually-hidden"> summary</span>
                  </span>
                  <span className={styles.widgetMeta}>
                    {health !== "ok" && (
                      <span
                        className={`${styles.healthBadge} ${
                          health === "missing" ? styles.healthBadgeMissing : ""
                        }`}
                      >
                        {health === "missing"
                          ? diagMessages.pinWarningMissing
                          : diagMessages.pinWarningUnavailable}
                      </span>
                    )}
                    <span className={styles.widgetValue}>
                      {" "}
                      {formatSummaryValue(widget, entities[widget.entityId])}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <FloorEnvironmentSummary />
      {extra}
    </div>
  );
}

export interface QuickControlsSlotProps {
  extra?: ReactNode;
}

/**
 * Active-floor quick device toggles and modal control launchers.
 */
export function QuickControlsSlot({ extra }: QuickControlsSlotProps) {
  const config = useDashboardStore((s) => s.config);
  const activeFloorId = useDashboardStore((s) => s.activeFloorId);
  const entities = useDashboardStore((s) => s.entities);
  const confirmedEntities = useDashboardStore((s) => s.confirmedEntities);
  const hasEntitySnapshot = useDashboardStore((s) => s.hasEntitySnapshot);
  const locale = useDashboardStore((s) => s.locale);
  const pendingEntityIds = useDashboardStore((s) => s.pendingEntityIds);
  const toggleLight = useDashboardStore((s) => s.toggleLight);
  const toggleSwitch = useDashboardStore((s) => s.toggleSwitch);
  const openEntityControl = useDashboardStore((s) => s.openEntityControl);
  const diagMessages = getDiagnosticsMessages(locale);

  const { activeFloor, floorEntities } = resolveActiveFloorState(config, activeFloorId);
  if (!activeFloor && !extra) {
    return null;
  }

  return (
    <div className={styles.sectionStack}>
      {activeFloor && (
        <>
          <h2 className={styles.sectionHeading}>{activeFloor.name} Devices</h2>
          <LightSummaryControls />
          <ul className={styles.deviceList}>
            {floorEntities.map((entity) => {
              const haState = entities[entity.entityId];
              const health = getEntityHealthStatus(
                entity.entityId,
                confirmedEntities,
                hasEntitySnapshot,
              );
              const isHealthy = health === "ok";
              const isToggleable =
                isHealthy && (entity.kind === "light" || entity.kind === "switch");
              const isOn = isHealthy && haState?.state === "on";
              const isPending = Boolean(pendingEntityIds[entity.entityId]);

              return (
                <li key={entity.id} className={styles.deviceItem} data-entity-health={health}>
                  <div className={styles.deviceMeta}>
                    <span className={styles.deviceName}>{entity.label}</span>
                    {!isHealthy && (
                      <span
                        className={`${styles.healthBadge} ${
                          health === "missing" ? styles.healthBadgeMissing : ""
                        }`}
                      >
                        {health === "missing"
                          ? diagMessages.pinWarningMissing
                          : diagMessages.pinWarningUnavailable}
                      </span>
                    )}
                  </div>
                  <div className={styles.deviceActions}>
                    {isToggleable && (
                      <button
                        type="button"
                        aria-pressed={isOn}
                        aria-busy={isPending}
                        className={`${styles.actionButton} ${
                          isOn ? styles.actionButtonPressed : ""
                        }`}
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
          <QuickControlTiles />
        </>
      )}
      {extra}
    </div>
  );
}
