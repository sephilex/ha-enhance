import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/tokens.css";
import "./styles/global.css";
import App from "./App";
import { createAppHaClient } from "./adapters/createHaClient";
import type { HaClientAdapter } from "./contracts";
import { DemoConfigLoader, createDemoHaClient } from "./demo/demoConfigLoader";

const configLoader = new DemoConfigLoader(import.meta.env.BASE_URL);

function createSafeInitialHaClient(): HaClientAdapter {
  try {
    return createAppHaClient({
      env: {
        DEV: import.meta.env.DEV,
        VITE_HA_MODE: import.meta.env.VITE_HA_MODE,
        VITE_HA_URL: import.meta.env.VITE_HA_URL,
        VITE_HA_TOKEN: import.meta.env.VITE_HA_TOKEN,
        VITE_HA_DEV_PROXY: import.meta.env.VITE_HA_DEV_PROXY,
      },
      configLoader,
      runtimeOrigin: window.location.origin,
    });
  } catch (err) {
    console.error("Falling back to Demo HA client:", err);
    return createDemoHaClient(configLoader);
  }
}

const haClient = createSafeInitialHaClient();

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Root element #root not found");
}

createRoot(rootElement).render(
  <StrictMode>
    <App haClient={haClient} configLoader={configLoader} />
  </StrictMode>,
);
