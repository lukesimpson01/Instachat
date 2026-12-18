import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const apiPort = Number(process.env.API_PORT) || 3001;

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:" + apiPort,
        changeOrigin: false
      }
    }
  },
  build: {
    sourcemap: true,
    target: "es2022"
  }
});
