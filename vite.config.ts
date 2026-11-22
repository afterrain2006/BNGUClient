import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import { nodePolyfills } from 'vite-plugin-node-polyfills';
import { fileURLToPath, URL } from 'node:url';

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(async () => ({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@core': fileURLToPath(new URL('./core', import.meta.url)),
      '@rules': fileURLToPath(new URL('./rules', import.meta.url)),
      '@protobufjs/inquire': fileURLToPath(
        new URL('./src/desktop/shims/protobuf-inquire-shim.cjs', import.meta.url)
      )
    }
  },
  plugins: [
    vue(),
    nodePolyfills({
      include: ['buffer', 'stream', 'util', 'path'],
      globals: { Buffer: true, process: true }
    })
  ],

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalizedId = id.replace(/\\/g, '/')

          if (
            normalizedId.includes('/node_modules/protobufjs/') ||
            normalizedId.includes('/node_modules/@protobufjs/') ||
            normalizedId.includes('/node_modules/long/')
          ) {
            return 'protobuf-runtime'
          }

          if (
            normalizedId.endsWith('/src/desktop/api.ts') ||
            normalizedId.includes('/rules/rm2026/') ||
            normalizedId.includes('/rules/rm2027/') ||
            normalizedId.endsWith('/rules/rm2026/generated/mqtt-proto.json') ||
            normalizedId.endsWith('/rules/rm2027/generated/mqtt-proto.json')
          ) {
            return 'mqtt-runtime'
          }

          if (normalizedId.includes('/node_modules/@tauri-apps/')) {
            return 'tauri-runtime'
          }

          return undefined
        }
      }
    }
  },
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
