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
