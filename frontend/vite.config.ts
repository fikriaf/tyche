import { defineConfig } from "vite";

export default defineConfig({
  build: {
    rolldownOptions: { input: ["index.html", "dashboard.html"] },
    assetsInlineLimit: 0, // the server's security policy blocks inlined fonts
    chunkSizeWarningLimit: 1100, // Three.js
  },
});
