import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { viteStaticCopy } from 'vite-plugin-static-copy';

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    viteStaticCopy({
      targets: [
        ...['Workers', 'ThirdParty', 'Assets', 'Widgets'].map(directory => ({
          src: `node_modules/cesium/Build/Cesium/${directory}/**/*`,
          dest: 'cesium',
          rename: { stripBase: 4 },
        })),
      {
        src: 'node_modules/cesium/Build/Cesium/Assets/approximateTerrainHeights.json',
        dest: 'cesium',
        rename: { stripBase: true },
      },
      ],
    }),
  ],
  server: {
    port: 5173,
    proxy: { '/api': 'http://localhost:8000' },
  },
});
