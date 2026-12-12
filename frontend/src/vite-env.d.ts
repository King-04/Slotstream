/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_CHAIN_API_URL?: string;
  readonly VITE_SUBMISSIONS_API_URL?: string;
  readonly VITE_DATA_MODE?: string;
  /** "1" builds the demo for an embedded, sandboxed viewer (hash routing, no frame guard). */
  readonly VITE_EMBED?: string;
  readonly VITE_FEE_ADDRESS?: string;
  readonly VITE_FEE_BPS_STREAM?: string;
  readonly VITE_FEE_BPS_ESCROW?: string;
  readonly VITE_FEE_BPS_CAMPAIGN?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
