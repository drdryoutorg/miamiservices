import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { viteSingleFile } from "vite-plugin-singlefile";

// `npm run build`        -> production app, talks to the FastAPI backend at /api
// `npm run build:demo`   -> one self-contained HTML file with an in-browser backend (for testing)
// `npm run build:tests`  -> one self-contained HTML test runner (src/tests)
//
// VITE_API_PROXY points the dev server's /api at the backend: the default suits
// `npm run dev` on your machine, docker-compose.dev.yml sets it to http://api:8000.
// VITE_POLL=true watches files by polling, which Docker bind mounts need on Windows and macOS.
export default defineConfig(({ mode }) => ({
  plugins: mode === "demo" || mode === "tests" ? [react(), viteSingleFile()] : [react()],
  build: mode === "tests"
    ? { outDir: "dist-tests", rollupOptions: { input: "tests.html" } }
    : { outDir: mode === "demo" ? "dist-demo" : "dist" },
  server: {
    proxy: { "/api": process.env.VITE_API_PROXY || "http://localhost:8000" },
    ...(process.env.VITE_POLL === "true" ? { watch: { usePolling: true, interval: 300 } } : {}),
  },
}));
