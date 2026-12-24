import { defineConfig } from "vite";
import { resolve } from "node:path";

export default defineConfig({
  build: {
    target: "node24",
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: true,
    minify: false,

    lib: {
      entry: {
        index: resolve(import.meta.dirname, "src/index.ts"),
        codecs: resolve(import.meta.dirname, "src/physical/codecs/index.ts"),
        physicalStorage: resolve(import.meta.dirname, "src/physical/composition/index.ts"),
      },
      formats: ["es", "cjs"],
      fileName: (format, entryName) =>
        entryName === "index"
          ? format === "es"
            ? "index.js"
            : "index.cjs"
          : format === "es"
            ? entryName === "codecs"
              ? "codecs.js"
              : "physical-storage.js"
            : entryName === "codecs"
              ? "codecs.cjs"
              : "physical-storage.cjs",
    },

    rolldownOptions: {
      external: [/^node:/, /^@duraxis\//],
    },
  },
});
