import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

// In development the dashboard talks to the backend through Vite's proxy:
// the browser only ever sees http://localhost:5173, so the backend needs no
// CORS change. Point it at another backend with VITE_BACKEND_URL in .env.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const backend = env.VITE_BACKEND_URL || 'http://localhost:4000';

  return {
    plugins: [react()],
    server: {
      port: 5173,
      proxy: {
        '/api': { target: backend, changeOrigin: true },
        '/ws': { target: backend.replace(/^http/, 'ws'), ws: true, changeOrigin: true },
      },
    },
  };
});
