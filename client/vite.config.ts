import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { DEV_REGION_KEYS } from '../shared/src/region-keys';
import { attestRegion } from './api/region';

const backend = 'http://127.0.0.1:3001';

/** Serves the Vercel Function in client/api/region.ts during development. Pretend to be elsewhere with REGION_DEV_COUNTRY=DE. */
function regionInDev(): Plugin {
  const env = loadEnv('development', '..', 'REGION_');
  return {
    name: 'region-in-dev',
    configureServer(server) {
      server.middlewares.use('/api/region', (req, res) => {
        const headers = new Headers({ 'x-vercel-ip-country': env.REGION_DEV_COUNTRY || 'US' });
        for (const name of ['x-vercel-ip-country', 'x-debrief-session']) {
          const value = req.headers[name];
          if (typeof value === 'string') headers.set(name, value);
        }
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(attestRegion(headers, DEV_REGION_KEYS.private)));
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), regionInDev()],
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
