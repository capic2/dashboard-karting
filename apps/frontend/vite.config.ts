import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import cesium from 'vite-plugin-cesium';
import path from 'path';

const configDirectory = import.meta.dirname;
const cesiumBuildRootPath = path.resolve(configDirectory, 'node_modules/cesium/Build');
const cesiumBuildPath = path.join(cesiumBuildRootPath, 'Cesium');

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    cesium({ cesiumBuildRootPath, cesiumBuildPath }),
  ],
  server: {
    port: 5173,
    proxy: { '/api': 'http://localhost:8000' },
  },
});
