import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

export const PRODUCTION_BASE = "/todopwa/";
export const manifest = {
    id: PRODUCTION_BASE,
    lang: "en",
    short_name: "Todo",
    name: "TODOPWA",
    description: "A private, offline-first productivity workspace.",
    icons: [
      {
        src: "favicon.ico",
        sizes: "64x64 32x32 24x24 16x16",
        type: "image/x-icon",
      },
      {
        src: "logo192.png",
        type: "image/png",
        sizes: "192x192",
      },
      {
        src: "logo512.png",
        type: "image/png",
        sizes: "512x512",
        purpose: "any maskable",
      },
    ],
    start_url: PRODUCTION_BASE,
    scope: PRODUCTION_BASE,
    display: "standalone",
    theme_color: "#c2410c",
    background_color: "#ffffff",
};

const compatibilityManifest = () => ({
  name: "todopwa-compatibility-manifest",
  generateBundle() {
    this.emitFile({ type: "asset", fileName: "manifest.json", source: JSON.stringify(manifest) });
  },
});

export const pwaOptions = {
  strategies: "injectManifest",
  srcDir: "src",
  filename: "service-worker.ts",
  registerType: "prompt",
  injectRegister: null,
  includeAssets: ["favicon.ico", "logo192.png", "logo512.png"],
  manifest,
  injectManifest: {
    globPatterns: ["**/*.{js,css,html,ico,png,jpg,webmanifest}", "manifest.json"],
  },
  devOptions: {
    enabled: false,
  },
};

export const createViteConfig = ({ command, isPreview = false }) => ({
  base: command === "build" || isPreview ? PRODUCTION_BASE : "/",
  plugins: [react(), compatibilityManifest(), VitePWA(pwaOptions)],
  build: {
    outDir: "dist",
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: "./src/setupTests.ts",
    css: true,
  },
});

export default defineConfig(createViteConfig);
