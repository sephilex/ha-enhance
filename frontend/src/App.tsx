import { useEffect, useMemo, type ComponentType } from "react";
import { ConnectionBanner } from "./components/ConnectionBanner";
import { MainCanvasSlot, type ViewportSlotProps } from "./components/MainCanvasSlot";
import { ModalHost } from "./components/ModalHost";
import { Sidebar } from "./components/Sidebar";
import type { ConfigLoader, HaClientAdapter } from "./contracts";
import { DashboardProvider, useDashboardStore } from "./state/DashboardContext";
import { createDashboardStore } from "./state/createDashboardStore";
import styles from "./App.module.css";

export interface AppProps {
  haClient: HaClientAdapter;
  configLoader: ConfigLoader;
  viewport?: ComponentType<ViewportSlotProps>;
}

function DashboardShell({ viewport }: { viewport?: ComponentType<ViewportSlotProps> }) {
  const loading = useDashboardStore((s) => s.loading);
  const config = useDashboardStore((s) => s.config);
  const error = useDashboardStore((s) => s.error);

  if (loading && !config) {
    return (
      <main className={styles.stateScreen}>
        <p>Loading smart home dashboard…</p>
      </main>
    );
  }

  if (!config) {
    return (
      <main className={styles.stateScreen}>
        <p role="alert">{error ?? "Unable to load dashboard configuration."}</p>
      </main>
    );
  }

  return (
    <div className={styles.shell}>
      <Sidebar />
      <MainCanvasSlot viewport={viewport} />
      <ConnectionBanner />
      <ModalHost />
      {error && (
        <div role="alert" className={styles.errorBanner}>
          {error}
        </div>
      )}
    </div>
  );
}

export default function App({ haClient, configLoader, viewport }: AppProps) {
  const store = useMemo(
    () => createDashboardStore(haClient, configLoader),
    [haClient, configLoader],
  );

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
