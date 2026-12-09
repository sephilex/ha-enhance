# Dev-Mode Live Home Assistant WebSocket & Reconnect Recovery

This guide explains how to connect the Vite dev server to a live Home Assistant instance for local development, verify WebSocket reconnect recovery, and confirm that production builds never embed long-lived access tokens.

> **Security & Privacy Note:** `.env.local` is gitignored. Never commit long-lived access tokens, private LAN/VPN IPs, or real entity IDs. Only use `.env.local` for local development via Vite dev mode (`import.meta.env.DEV === true`).

## 1. Local Setup (`.env.local`)

Copy `.env.example` to `.env.local` at the repository root (Vite reads env files from `envDir: ".."`):

```sh
cp .env.example .env.local
```

Update `.env.local`:

```dotenv
VITE_HA_MODE=live
VITE_HA_URL=http://homeassistant.local:8123
# Or an HTTP/HTTPS address such as http://192.0.2.10:8123
VITE_HA_TOKEN=<YOUR_LONG_LIVED_ACCESS_TOKEN>
VITE_HA_DEV_PROXY=true
VITE_EXTERNAL_CONFIG_URL=/api/ha_enhance/config
```

Start the frontend dev server:

```sh
cd frontend
pnpm run dev
```

### How the Vite Dev Proxy Works

When `VITE_HA_DEV_PROXY` is unset or `true`, `frontend/vite.config.ts` uses `buildHaDevProxy(env.VITE_HA_URL)` to proxy same-origin requests from the Vite dev server to Home Assistant (when `VITE_HA_DEV_PROXY=false`, Vite skips registering the proxy):

- `/api/websocket` (`ws: true`, `changeOrigin: true`) — native WebSocket tunnel for `home-assistant-js-websocket`
- `/api` (`changeOrigin: true`) — REST & camera snapshot proxy (`/api/camera_proxy/...`)
- `/local` (`changeOrigin: true`) — Home Assistant `/local` static assets

The browser connects to `window.location.origin` (same origin as the Vite dev server), avoiding cross-origin WebSocket/CORS issues during local development. Set `VITE_HA_DEV_PROXY=false` only if you intentionally want the browser to connect directly to `VITE_HA_URL` (requires CORS configuration in Home Assistant).

## 2. Live WebSocket Verification Checklist

1. **Initial connect & entity sync**
   - Open the Vite dev URL in the browser.
   - Confirm the sidebar connection indicator displays **Connected** and no top connection recovery banner is rendered.
   - Inspect DevTools Network (`WS`) and confirm a single active WebSocket connection to `/api/websocket` completes authentication and subscribes to entity state updates.
2. **Service calls over native WebSocket**
   - Toggle an entity or open a device modal (e.g. `light.demo_living_ceiling` or a climate/cover control) and change its state.
   - Verify the change propagates to Home Assistant and reflects in the UI without page reload.
3. **Camera snapshot resolution**
   - Open a camera modal (e.g. `camera.demo_front_porch`).
   - Confirm the snapshot resolves from `attributes.entity_picture` or falls back to `/api/camera_proxy/<entity_id>` over the proxy.

## 3. Network Drop & Home Assistant Restart Recovery Checklist

1. **Simulate network drop**
   - Toggle **Offline** in browser DevTools (or pause network connectivity briefly) while the dashboard is open.
   - Verify the non-blocking top status banner appears with `"Connection lost — reconnecting to Home Assistant…"` (`role="status"`, `aria-live="polite"`).
   - Verify underlying floorplan pins and sidebar floor controls remain clickable (`pointer-events: none` on the banner container).
2. **Remote state mutation while offline**
   - While disconnected, toggle an entity directly inside Home Assistant (for example via the HA UI or another device).
3. **Restore connection or restart Home Assistant**
   - Restore network connectivity (or wait for Home Assistant to finish restarting).
   - Verify `LiveHaClient` catches the `ready` event, tears down and re-subscribes `subscribeEntities`, and reconciles the latest Home Assistant state snapshot automatically.
   - Verify the reconnect banner disappears automatically without a manual page reload.

## 4. Safari 15 Build & Token-Stripping Verification

Production builds (`vite build`) enforce three safeguards so developer tokens and local `.env.local` dev settings never leak or break built bundles:

1. `frontend/vite.config.ts` defines `VITE_HA_MODE="demo"`, clears `VITE_HA_TOKEN` / `VITE_HA_URL` / `VITE_HA_DEV_PROXY` when `command === "build"`, and runs a bundle-inspection plugin (`ha-enhance-strip-dev-env-guard`) that fails the build if non-empty dev token/URL values appear in emitted assets.
2. `resolveHaClientConfig` in `frontend/src/adapters/createHaClient.ts` rejects `VITE_HA_MODE=live` whenever `env.DEV !== true`.
3. `frontend/src/tooling/buildSecurity.test.ts` automatically verifies token/URL stripping and proxy disabling during `pnpm run verify`.

Verify these safeguards and Safari 15.6 CSS/JS targets cleanly from a shell without leaving `.env.local` secrets behind:

```sh
cd frontend
VITE_HA_MODE=live VITE_HA_URL=http://homeassistant.local:8123 VITE_HA_TOKEN=secret-check-token pnpm run build
! grep -rn "secret-check-token" dist/
pnpm run verify
```

Confirm:
- `grep` finds zero matches for `secret-check-token` in `frontend/dist/`.
- `pnpm run verify` passes `tsc --noEmit`, all Vitest suites, schema export, Safari 15 production build (`target: "safari15"`, `cssTarget: "safari15"`), and `check-css-compat.mjs`.
