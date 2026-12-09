/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_HA_MODE?: string;
  readonly VITE_HA_URL?: string;
  readonly VITE_HA_TOKEN?: string;
  readonly VITE_HA_DEV_PROXY?: string;
  readonly VITE_EXTERNAL_CONFIG_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
