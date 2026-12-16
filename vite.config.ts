import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      "@config": path.resolve(__dirname, "./config.json"),
      buffer: "buffer",
    },
  },
  define: {
    global: "globalThis",
  },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    proxy: {
      "/proxy/explorer": {
        target: "https://explorer.sealnetchain.tech",
        changeOrigin: true,
        secure: true,
        rewrite: (p) => p.replace(/^\/proxy\/explorer/, ""),
      },
      "/proxy/pool": {
        target: "https://pool.sealnetchain.tech",
        changeOrigin: true,
        secure: true,
        rewrite: (p) => p.replace(/^\/proxy\/pool/, ""),
      },
      "/proxy/website": {
        target: "https://www.sealnetchain.tech",
        changeOrigin: true,
        secure: true,
        rewrite: (p) => p.replace(/^\/proxy\/website/, ""),
      },
    },
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  build: {
    target: ["es2022", "chrome105", "safari15"],
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, "index.html"),
        splash: path.resolve(__dirname, "splash.html"),
      },
    },
  },
});
