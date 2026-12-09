import { useEffect, useMemo, useState, type ComponentType } from "react";
import { ConnectionBanner } from "./components/ConnectionBanner";
import { DiagnosticsBadge } from "./components/DiagnosticsBadge";
import { DiagnosticsDrawer } from "./components/DiagnosticsDrawer";
import type { ViewportSlotProps } from "./components/MainCanvasSlot";
import { ModalHost } from "./components/ModalHost";
import { ResponsiveShell } from "./components/ResponsiveShell";
import { SchemaVersionBanner } from "./components/SchemaVersionBanner";
import { ToastHost } from "./components/ToastHost";
import type { ConfigLoader, HaClientAdapter } from "./contracts";
import { DEFAULT_LOCALE, getDiagnosticsMessages, type Locale } from "./i18n/messages";
import { DashboardProvider, useDashboardStore } from "./state/DashboardContext";
import { createDashboardStore } from "./state/createDashboardStore";
import type { OptimisticTimeoutPolicy } from "./state/optimisticEngine";
import styles from "./App.module.css";

export interface AppProps {
  haClient: HaClientAdapter;
  configLoader: ConfigLoader;
  viewport?: ComponentType<ViewportSlotProps>;
  optimisticTimeouts?: OptimisticTimeoutPolicy;
  locale?: Locale;
}

function DashboardShell({ viewport }: { viewport?: ComponentType<ViewportSlotProps> }) {
  const loading = useDashboardStore((s) => s.loading);
  const config = useDashboardStore((s) => s.config);
  const error = useDashboardStore((s) => s.error);
  const schemaVersionWarning = useDashboardStore((s) => s.schemaVersionWarning);
  const configDiagnostics = useDashboardStore((s) => s.configDiagnostics);
  const locale = useDashboardStore((s) => s.locale);
  const diagMessages = getDiagnosticsMessages(locale);

  if (loading && !config) {
    return (
      <main className={styles.stateScreen}>
        <p>Loading smart home dashboard…</p>
      </main>
    );
  }

  if (!config) {
    const hasDiagnostics = schemaVersionWarning !== null || configDiagnostics.length > 0;
    return (
      <main className={styles.stateScreen}>
        {hasDiagnostics ? (
          <div className={styles.stateScreenDiagnostics}>
            <SchemaVersionBanner />
            <div className={styles.stateScreenActions}>
              <DiagnosticsBadge />
            </div>
            {schemaVersionWarning ? (
              <p className={styles.fallbackAlert}>{diagMessages.noValidFloorsFallbackMessage}</p>
            ) : (
              <p role="alert" className={styles.fallbackAlert}>
                {error ?? diagMessages.noValidFloorsFallbackMessage}
              </p>
            )}
            <DiagnosticsDrawer />
          </div>
        ) : (
          <p role="alert">{error ?? "Unable to load dashboard configuration."}</p>
        )}
      </main>
    );
  }

  return (
    <ResponsiveShell
      viewport={viewport}
      topBanner={schemaVersionWarning ? <SchemaVersionBanner /> : undefined}
      headerActions={<DiagnosticsBadge />}
      overlays={
        <>
          <ConnectionBanner />
          <ModalHost />
          <DiagnosticsDrawer />
          <ToastHost />
          {error && (
            <div role="alert" className={styles.errorBanner}>
              {error}
            </div>
          )}
        </>
      }
    />
  );
}

export default function App({
  haClient,
  configLoader,
  viewport,
  optimisticTimeouts,
  locale,
}: AppProps) {
  // Timeout policy is captured once at mount so inline object literals do not rebuild the store or drop WS.
  const [initialOptions] = useState(() => ({ optimisticTimeouts, locale }));

  const store = useMemo(
    () => createDashboardStore(haClient, configLoader, initialOptions),
    [haClient, configLoader, initialOptions],
  );

  useEffect(() => {
    store.getState().setLocale(locale ?? DEFAULT_LOCALE);
  }, [store, locale]);

  useEffect(() => {
    let cancelled = false;
    let dispose: (() => void) | undefined;

    void store.getState().initialize().then((cleanup) => {
      if (cancelled) {
        cleanup();
      } else {
        dispose = cleanup;
      }
    });

    return () => {
      cancelled = true;
      dispose?.();
      void haClient.disconnect();
    };
  }, [store, haClient]);

  return (
    <DashboardProvider store={store} haClient={haClient}>
      <DashboardShell viewport={viewport} />
    </DashboardProvider>
  );
}
