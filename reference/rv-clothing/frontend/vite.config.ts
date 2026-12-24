/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";

/**
 * RV Clothing ERP — build, dev server and unit-test configuration.
 *
 * The dev server is pinned to 8080 (strictPort) because the PHP API's CORS list
 * in local mode names exactly http://localhost:8090 and http://127.0.0.1:8090 —
 * a silently chosen 8091 would fail every request with a CORS error instead of
 * a clear "port in use".
 */
export default defineConfig({
  server: {
    port: 8090,
    strictPort: true,
  },
  preview: {
    port: 8090,
    strictPort: true,
  },
  plugins: [react()],
  resolve: {
    alias: { "@": path.resolve(__dirname, "./src") },
  },
  build: {
    rollupOptions: {
      output: {
        /*
         * Pages are already split by the lazy routes in src/routes/*. These
         * vendor groups keep the libraries every page shares in long-lived
         * chunks, so a deploy that changes one page does not bust them.
         */
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (/[\\/]node_modules[\\/](react|react-dom|react-router|react-router-dom|@remix-run|scheduler)[\\/]/.test(id)) {
            return "react";
          }
          if (id.includes("@radix-ui")) return "radix";
          if (/[\\/]node_modules[\\/]xlsx[\\/]/.test(id)) return "xlsx";
          return undefined;
        },
      },
    },
  },
  test: {
    environment: "jsdom",
    // The App shell tests render the whole lazy-loaded app cold; 5s is too tight on a busy machine.
    testTimeout: 15000,
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.{test,spec}.{ts,tsx}"],
    css: false,
  },
});
