export type Locale = "en" | "zh-CN";

export const DEFAULT_LOCALE: Locale = "en";

export interface UiMessages {
  notificationsRegionLabel: string;
  closeLabel: string;
}

const UI_MESSAGES: Record<Locale, UiMessages> = {
  en: {
    notificationsRegionLabel: "Notifications",
    closeLabel: "Close",
  },
  "zh-CN": {
    notificationsRegionLabel: "通知",
    closeLabel: "关闭",
  },
};

/**
 * Return localized chrome labels for UI regions and controls.
 */
export function getUiMessages(locale: Locale = DEFAULT_LOCALE): UiMessages {
  return UI_MESSAGES[locale] ?? UI_MESSAGES[DEFAULT_LOCALE];
}

/**
 * Format a localized toast message when an optimistic service call rejects.
 */
export function serviceFailed(
  params: { label: string; reason: string },
  locale: Locale = DEFAULT_LOCALE,
): string {
  if (locale === "zh-CN") {
    return `「${params.label}」控制失败（${params.reason}），已恢复上次确认状态。`;
  }
  return `${params.label} failed to update (${params.reason}); reverted to confirmed state.`;
}

/**
 * Format a localized toast message when an optimistic update exceeds its domain timeout.
 */
export function serviceTimeout(
  params: { label: string; timeoutMs: number },
  locale: Locale = DEFAULT_LOCALE,
): string {
  const seconds = Math.max(1, Math.round(params.timeoutMs / 1000));
  if (locale === "zh-CN") {
    return `「${params.label}」在 ${seconds} 秒内未收到状态确认，已回滚。`;
  }
  return `${params.label} did not confirm within ${seconds}s; reverted to confirmed state.`;
}

/**
 * Format a localized toast message when connection drops mid-flight before confirmation.
 */
export function disconnectedMidFlight(
  params: { label: string },
  locale: Locale = DEFAULT_LOCALE,
): string {
  if (locale === "zh-CN") {
    return `连接已断开，「${params.label}」已恢复上次确认状态。`;
  }
  return `Connection lost before ${params.label} confirmed; reverted to confirmed state.`;
}

export type DiagnosticsConfigIssueCode =
  | "invalid_root"
  | "unsupported_schema_version"
  | "unknown_top_level_key"
  | "invalid_dashboard_metadata"
  | "invalid_floors_section"
  | "invalid_overlay"
  | "invalid_floor"
  | "duplicate_floor_id"
  | "invalid_default_floor"
  | "invalid_entities_section"
  | "invalid_entity"
  | "duplicate_entity_id"
  | "duplicate_ha_entity_id"
  | "dangling_entity_floor"
  | "duplicate_overlay_id"
  | "dangling_overlay_entity"
  | "invalid_summary_section"
  | "invalid_summary_widget"
  | "dangling_summary_floor"
  | "invalid_floor_environment"
  | "invalid_quick_tiles_section"
  | "invalid_quick_tile"
  | "duplicate_quick_tile_id";

export interface DiagnosticsMessages {
  schemaBannerTitle: string;
  inspectDiagnosticsLabel: string;
  badgeLabel: string;
  drawerTitle: string;
  closeLabel: string;
  schemaVersionSectionTitle: string;
  configIssuesSectionTitle: string;
  missingEntitiesSectionTitle: string;
  noIssuesMessage: string;
  noConfigIssuesMessage: string;
  noMissingEntitiesMessage: string;
  statusMissingLabel: string;
  statusUnavailableLabel: string;
  pinWarningMissing: string;
  pinWarningUnavailable: string;
  sourceEntityLabel: string;
  sourceSummaryWidgetLabel: string;
  pathRootLabel: string;
  expectedVersionLabel: string;
  foundVersionLabel: string;
  noValidFloorsFallbackMessage: string;
}

const DIAGNOSTICS_MESSAGES: Record<Locale, DiagnosticsMessages> = {
  en: {
    schemaBannerTitle: "Unsupported configuration schema version",
    inspectDiagnosticsLabel: "Inspect diagnostics",
    badgeLabel: "Diagnostics",
    drawerTitle: "Dashboard Diagnostics",
    closeLabel: "Close",
    schemaVersionSectionTitle: "Schema Version",
    configIssuesSectionTitle: "Configuration Issues",
    missingEntitiesSectionTitle: "Missing & Unavailable Entities",
    noIssuesMessage: "No configuration or entity diagnostics detected.",
    noConfigIssuesMessage: "No configuration validation issues.",
    noMissingEntitiesMessage: "All configured entities are present and available.",
    statusMissingLabel: "Missing",
    statusUnavailableLabel: "Unavailable",
    pinWarningMissing: "Missing in HA",
    pinWarningUnavailable: "Unavailable",
    sourceEntityLabel: "Pin",
    sourceSummaryWidgetLabel: "Summary widget",
    pathRootLabel: "(root)",
    expectedVersionLabel: "Supported version",
    foundVersionLabel: "Found version",
    noValidFloorsFallbackMessage:
      "No valid floor sections could be rendered. Open Diagnostics to inspect the full report.",
  },
  "zh-CN": {
    schemaBannerTitle: "不支持的配置架构版本",
    inspectDiagnosticsLabel: "查看诊断",
    badgeLabel: "诊断",
    drawerTitle: "仪表盘诊断",
    closeLabel: "关闭",
    schemaVersionSectionTitle: "架构版本",
    configIssuesSectionTitle: "配置校验问题",
    missingEntitiesSectionTitle: "缺失与不可用实体",
    noIssuesMessage: "未检测到配置或实体诊断问题。",
    noConfigIssuesMessage: "无配置校验问题。",
    noMissingEntitiesMessage: "所有已配置实体均存在且可用。",
    statusMissingLabel: "缺失",
    statusUnavailableLabel: "不可用",
    pinWarningMissing: "HA 中缺失",
    pinWarningUnavailable: "不可用",
    sourceEntityLabel: "点位",
    sourceSummaryWidgetLabel: "摘要组件",
    pathRootLabel: "（根节点）",
    expectedVersionLabel: "支持版本",
    foundVersionLabel: "当前版本",
    noValidFloorsFallbackMessage: "未能解析出任何有效楼层配置，请打开「诊断」查看详细报告。",
  },
};

/**
 * Return localized chrome, section headings, and status labels for diagnostics UI.
 */
export function getDiagnosticsMessages(
  locale: Locale = DEFAULT_LOCALE,
): DiagnosticsMessages {
  return DIAGNOSTICS_MESSAGES[locale] ?? DIAGNOSTICS_MESSAGES[DEFAULT_LOCALE];
}

/**
 * Format an arbitrary schemaVersion value safely without ever throwing.
 */
export function formatSchemaVersionValue(
  found: unknown,
  locale: Locale = DEFAULT_LOCALE,
): string {
  if (found === undefined) {
    return locale === "zh-CN" ? "缺失" : "missing";
  }
  if (found === null) {
    return "null";
  }
  if (
    typeof found === "number" ||
    typeof found === "string" ||
    typeof found === "boolean" ||
    typeof found === "bigint"
  ) {
    return String(found);
  }
  try {
    return JSON.stringify(found) ?? Object.prototype.toString.call(found);
  } catch {
    return "[unserializable]";
  }
}

/**
 * Format a localized warning message when config schemaVersion does not match supported version.
 */
export function formatUnsupportedSchemaVersion(
  params: { found: unknown; expected: number },
  locale: Locale = DEFAULT_LOCALE,
): string {
  const foundText = formatSchemaVersionValue(params.found, locale);
  if (locale === "zh-CN") {
    return `配置 schemaVersion=${foundText} 不受支持（支持 v${params.expected}）。已尝试按兼容模式解析有效楼层与点位。`;
  }
  return `Unsupported config schemaVersion ${foundText} (supported v${params.expected}). Attempting tolerant fallback for compatible sections.`;
}

/**
 * Format the accessible name for the diagnostics pill button while preserving visible text order (WCAG 2.5.3).
 */
export function formatDiagnosticsBadgeAriaLabel(
  count: number,
  locale: Locale = DEFAULT_LOCALE,
): string {
  if (locale === "zh-CN") {
    return `诊断：${count} 个问题`;
  }
  return count === 1 ? "Diagnostics: 1 issue" : `Diagnostics: ${count} issues`;
}

/**
 * Format a localized diagnostic description for an entity missing from Home Assistant state.
 */
export function formatMissingEntityMessage(
  params: { entityId: string; label: string },
  locale: Locale = DEFAULT_LOCALE,
): string {
  if (locale === "zh-CN") {
    return `在 Home Assistant 状态中未找到实体「${params.label}」（${params.entityId}）。`;
  }
  return `Entity "${params.label}" (${params.entityId}) was not found in Home Assistant state.`;
}

/**
 * Format a localized diagnostic description for an entity reporting unavailable state.
 */
export function formatUnavailableEntityMessage(
  params: { entityId: string; label: string },
  locale: Locale = DEFAULT_LOCALE,
): string {
  if (locale === "zh-CN") {
    return `实体「${params.label}」（${params.entityId}）在 Home Assistant 中当前不可用。`;
  }
  return `Entity "${params.label}" (${params.entityId}) is currently unavailable in Home Assistant.`;
}

/**
 * Format a localized warning badge label for an individual floorplan entity pin.
 */
export function formatPinWarningBadge(
  params: { entityId: string; label: string; status: "missing" | "unavailable" },
  locale: Locale = DEFAULT_LOCALE,
): string {
  if (locale === "zh-CN") {
    return params.status === "missing"
      ? `${params.label}：实体缺失（${params.entityId}）`
      : `${params.label}：不可用（${params.entityId}）`;
  }
  return params.status === "missing"
    ? `${params.label}: missing entity (${params.entityId})`
    : `${params.label}: unavailable (${params.entityId})`;
}

export interface ConfigIssueFormatParams {
  code: DiagnosticsConfigIssueCode;
  key?: string;
  id?: string;
  entityId?: string;
  floorId?: string;
  detail?: string;
}

/**
 * Format a concise localized diagnostic description for a tolerant configuration issue.
 */
export function formatConfigIssueMessage(
  params: ConfigIssueFormatParams,
  locale: Locale = DEFAULT_LOCALE,
): string {
  const detailSuffix = params.detail ? (locale === "zh-CN" ? `（${params.detail}）` : ` (${params.detail})`) : "";

  switch (params.code) {
    case "invalid_root":
      return locale === "zh-CN"
        ? "配置根节点必须是非空 JSON/YAML 对象。"
        : "Dashboard configuration root must be a non-null object.";
    case "unsupported_schema_version":
      return locale === "zh-CN"
        ? `不支持的架构版本${detailSuffix}。`
        : `Unsupported schema version${detailSuffix}.`;
    case "unknown_top_level_key":
      return locale === "zh-CN"
        ? `已忽略未知顶级字段「${params.key ?? ""}」。`
        : `Ignored unknown top-level key "${params.key ?? ""}".`;
    case "invalid_dashboard_metadata":
      return locale === "zh-CN"
        ? `dashboard 元数据无效，已回退默认标题${detailSuffix}。`
        : `Invalid dashboard metadata; fell back to safe defaults${detailSuffix}.`;
    case "invalid_floors_section":
      return locale === "zh-CN"
        ? "floors 必须包含至少一个有效楼层配置。"
        : "floors must be a non-empty array with at least one valid floor.";
    case "invalid_overlay":
      return locale === "zh-CN"
        ? `已跳过无效叠加图层${params.id ? `「${params.id}」` : ""}${detailSuffix}。`
        : `Dropped invalid overlay${params.id ? ` "${params.id}"` : ""}${detailSuffix}.`;
    case "invalid_floor":
      return locale === "zh-CN"
        ? `已跳过无效楼层配置${params.id ? `「${params.id}」` : ""}${detailSuffix}。`
        : `Dropped invalid floor${params.id ? ` "${params.id}"` : ""}${detailSuffix}.`;
    case "duplicate_floor_id":
      return locale === "zh-CN"
        ? `已忽略重复的楼层 ID「${params.id ?? ""}」。`
        : `Dropped duplicate floor id "${params.id ?? ""}".`;
    case "invalid_default_floor":
      return locale === "zh-CN"
        ? `defaultFloorId「${params.floorId ?? ""}」未匹配任何有效楼层，已忽略。`
        : `Ignored dangling defaultFloorId "${params.floorId ?? ""}".`;
    case "invalid_entities_section":
      return locale === "zh-CN"
        ? "entities 区块格式无效，已回退为空数组。"
        : "Invalid entities section; fell back to an empty list.";
    case "invalid_entity":
      return locale === "zh-CN"
        ? `已跳过无效实体点位${params.id ? `「${params.id}」` : ""}${detailSuffix}。`
        : `Dropped invalid entity binding${params.id ? ` "${params.id}"` : ""}${detailSuffix}.`;
    case "duplicate_entity_id":
      return locale === "zh-CN"
        ? `已忽略重复的点位绑定 ID「${params.id ?? ""}」。`
        : `Dropped duplicate entity binding id "${params.id ?? ""}".`;
    case "duplicate_ha_entity_id":
      return locale === "zh-CN"
        ? `已忽略重复的 HA entityId「${params.entityId ?? ""}」。`
        : `Dropped duplicate Home Assistant entityId "${params.entityId ?? ""}".`;
    case "dangling_entity_floor":
      return locale === "zh-CN"
        ? `实体「${params.entityId ?? ""}」引用了不存在的楼层「${params.floorId ?? ""}」，已跳过。`
        : `Dropped entity "${params.entityId ?? ""}" referencing unknown floorId "${params.floorId ?? ""}".`;
    case "duplicate_overlay_id":
      return locale === "zh-CN"
        ? `楼层「${params.floorId ?? ""}」存在重复叠加图层 ID「${params.id ?? ""}」，已忽略。`
        : `Dropped duplicate overlay id "${params.id ?? ""}" on floor "${params.floorId ?? ""}".`;
    case "dangling_overlay_entity":
      return locale === "zh-CN"
        ? `叠加图层「${params.id ?? ""}」引用了不存在或已剔除的实体「${params.entityId ?? ""}」，已跳过。`
        : `Dropped overlay "${params.id ?? ""}" referencing unknown entityId "${params.entityId ?? ""}".`;
    case "invalid_summary_section":
      return locale === "zh-CN"
        ? "summaryWidgets 区块格式无效，已忽略。"
        : "Invalid summaryWidgets section; ignored.";
    case "invalid_summary_widget":
      return locale === "zh-CN"
        ? `已跳过无效摘要组件${params.id ? `「${params.id}」` : ""}${detailSuffix}。`
        : `Dropped invalid summary widget${params.id ? ` "${params.id}"` : ""}${detailSuffix}.`;
    case "dangling_summary_floor":
      return locale === "zh-CN"
        ? `摘要组件「${params.id ?? ""}」引用了不存在的楼层「${params.floorId ?? ""}」，已跳过。`
        : `Dropped summary widget "${params.id ?? ""}" referencing unknown floorId "${params.floorId ?? ""}".`;
    case "invalid_floor_environment":
      return locale === "zh-CN"
        ? `楼层「${params.floorId ?? ""}」的 environment 配置无效，已忽略${detailSuffix}。`
        : `Dropped invalid environment configuration on floor "${params.floorId ?? ""}"${detailSuffix}.`;
    case "invalid_quick_tiles_section":
      return locale === "zh-CN"
        ? `楼层「${params.floorId ?? ""}」的 quickTiles 格式无效，已忽略。`
        : `Invalid quickTiles section on floor "${params.floorId ?? ""}"; ignored.`;
    case "invalid_quick_tile":
      return locale === "zh-CN"
        ? `已跳过无效快捷控制瓷砖${params.id ? `「${params.id}」` : ""}${detailSuffix}。`
        : `Dropped invalid quick tile${params.id ? ` "${params.id}"` : ""}${detailSuffix}.`;
    case "duplicate_quick_tile_id":
      return locale === "zh-CN"
        ? `楼层「${params.floorId ?? ""}」存在重复快捷控制瓷砖 ID「${params.id ?? ""}」，已忽略。`
        : `Dropped duplicate quick tile id "${params.id ?? ""}" on floor "${params.floorId ?? ""}".`;
  }
}
