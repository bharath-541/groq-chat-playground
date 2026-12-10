import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

const clientDirectory = fileURLToPath(new URL('./', import.meta.url));

export default defineConfig(({ mode }) => {
  const { API_PROXY_TARGET } = loadEnv(mode, clientDirectory, 'API_PROXY_TARGET');
  return {
    plugins: [react()],
    server: {
      proxy: {
        '/api': {
          target: API_PROXY_TARGET || 'http://127.0.0.1:3001',
          changeOrigin: false,
        },
      },
    },
  };
});
