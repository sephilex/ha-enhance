import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/tokens.css";
import "./styles/global.css";
import App from "./App";
import { createAppHaClient } from "./adapters/createHaClient";
import { DemoConfigLoader } from "./demo/demoConfigLoader";

const configLoader = new DemoConfigLoader(import.meta.env.BASE_URL);
const haClient = createAppHaClient({
  env: {
    DEV: import.meta.env.DEV,
    VITE_HA_MODE: import.meta.env.VITE_HA_MODE,
    VITE_HA_URL: import.meta.env.VITE_HA_URL,
    VITE_HA_TOKEN: import.meta.env.VITE_HA_TOKEN,
    VITE_HA_DEV_PROXY: import.meta.env.VITE_HA_DEV_PROXY,
    VITE_EXTERNAL_CONFIG_URL: import.meta.env.VITE_EXTERNAL_CONFIG_URL,
  },
  configLoader,
  runtimeOrigin: window.location.origin,
});

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Root element #root not found");
}

createRoot(rootElement).render(
  <StrictMode>
    <App haClient={haClient} configLoader={configLoader} />
  </StrictMode>,
);
