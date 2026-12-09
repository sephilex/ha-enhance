const ENTRYPOINT_PATH = "/ha-enhance/";
const TAG_NAME = "ha-enhance-panel-launcher";

class HaEnhancePanelLauncher extends HTMLElement {
  constructor() {
    super();
    this._rendered = false;
    this._redirected = false;
  }

  connectedCallback() {
    if (!this._rendered) {
      this._render();
      this._rendered = true;
    }
    if (!this._redirected && window.location.pathname !== ENTRYPOINT_PATH) {
      this._redirected = true;
      window.location.replace("/ha-enhance/");
    }
  }

  _render() {
    const root = this.shadowRoot || this.attachShadow({ mode: "open" });
    root.innerHTML = [
      "<style>",
      ":host { display: flex; align-items: center; justify-content: center; min-height: 100%; padding: 24px; background: #0f1115; color: #eef2f7; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; }",
      ":host([hidden]) { display: none; }",
      "a { color: #38bdf8; font-weight: 600; text-decoration: none; padding: 12px 20px; border-radius: 10px; border: 1px solid rgba(56, 189, 248, 0.4); }",
      "a:focus-visible { outline: 2px solid #38bdf8; outline-offset: 2px; }",
      "</style>",
      '<a href="/ha-enhance/">Open HA Enhance</a>',
    ].join("");
  }
}

if (!customElements.get(TAG_NAME)) {
  customElements.define(TAG_NAME, HaEnhancePanelLauncher);
}
