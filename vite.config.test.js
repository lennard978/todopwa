import { describe, expect, test } from "vitest";
import {
  createViteConfig,
  PRODUCTION_BASE,
  pwaOptions,
} from "./vite.config.mjs";

describe("Vite deployment configuration", () => {
  test("uses the GitHub Pages base and dist output for production", () => {
    const config = createViteConfig({ command: "build" });

    expect(config.base).toBe("/todopwa/");
    expect(config.build.outDir).toBe("dist");
  });

  test("uses the root base for the local development server", () => {
    const config = createViteConfig({ command: "serve" });

    expect(config.base).toBe("/");
    expect(PRODUCTION_BASE).toBe("/todopwa/");
  });

  test("serves the production base from a local preview", () => {
    const config = createViteConfig({ command: "serve", isPreview: true });

    expect(config.base).toBe("/todopwa/");
  });

  test("uses one prompt-driven custom service worker", () => {
    expect(pwaOptions).toMatchObject({
      strategies: "injectManifest",
      filename: "service-worker.js",
      registerType: "prompt",
      injectRegister: null,
      manifest: {
        start_url: "/todopwa/",
        scope: "/todopwa/",
        display: "standalone",
      },
    });
  });
});
