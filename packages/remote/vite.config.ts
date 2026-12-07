import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The phone remote, served by the companion surface (:8081, packages/server/src/companion.ts).
export default defineConfig({
  plugins: [react()],
  build: { outDir: "dist", emptyOutDir: true },
  server: {
    port: 5174,
    proxy: {
      // SHELF_API points the dev remote at another companion, e.g. the Pi test box.
      "/api": { target: process.env.SHELF_API ?? "http://localhost:8081", ws: true, changeOrigin: true },
    },
  },
});
