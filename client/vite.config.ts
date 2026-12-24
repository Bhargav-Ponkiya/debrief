import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const backend = 'http://127.0.0.1:3001';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    // In development the API and Socket.IO are proxied, so VITE_API_URL can stay empty.
    proxy: {
      '/api': { target: backend, changeOrigin: true },
      '/socket.io': { target: backend, ws: true },
    },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    // livekit-client alone is ~610 kB minified. It is split into its own chunk and loaded only
    // when a call starts, so the landing page stays small (~70 kB gzipped of JS).
    chunkSizeWarningLimit: 650,
    rollupOptions: {
      output: {
        // livekit-client is large and only needed once a call starts.
        manualChunks(id) {
          if (id.includes('node_modules/livekit-client')) return 'livekit';
          if (id.includes('node_modules/socket.io-client') || id.includes('node_modules/engine.io-client')) return 'socket';
          return undefined;
        },
      },
    },
  },
});
