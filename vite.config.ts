import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Cross-origin isolation gives the page SharedArrayBuffer, which lets Stop interrupt a running
// Python script. `credentialless` keeps third-party tiles and COGs loading without CORP headers.
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'credentialless',
};

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { headers: isolation, port: 5173 },
  preview: { headers: isolation, port: 4173 },
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    // Monaco, MapLibre and deck.gl are large by nature; each is its own long-cached chunk.
    chunkSizeWarningLimit: 5000,
    // deck.gl's optional GeoArrow code probes for newer Arrow types than DuckDB ships. We never pass
    // it GeoArrow data, so the warnings about those missing exports are noise.
    rolldownOptions: { checks: { importIsUndefined: false } },
  },
  test: { include: ['tests/unit/**/*.test.ts'], environment: 'node' },
});
