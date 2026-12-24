/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Backend origin, e.g. https://debrief-api.onrender.com. Empty in development. */
  readonly VITE_API_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
