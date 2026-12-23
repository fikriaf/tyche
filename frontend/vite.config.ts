import { defineConfig } from "vite";

export default defineConfig({
  build: {
    rolldownOptions: {
      input: ["index.html", "dashboard.html", "docs.html"],
      checks: { moduleLevelDirective: false }, // Astryx marks its files "use client", which means nothing here
    },
    assetsInlineLimit: 0, // the server's security policy blocks inlined fonts
    chunkSizeWarningLimit: 1600, // Astryx and the Stellar SDK
  },
});
