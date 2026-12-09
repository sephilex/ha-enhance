import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/tokens.css";
import "./styles/global.css";
import App from "./App";
import { DemoConfigLoader, createDemoHaClient } from "./demo/demoConfigLoader";

const configLoader = new DemoConfigLoader(import.meta.env.BASE_URL);
const haClient = createDemoHaClient(configLoader);

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Root element #root not found");
}

createRoot(rootElement).render(
  <StrictMode>
    <App haClient={haClient} configLoader={configLoader} />
  </StrictMode>,
);
