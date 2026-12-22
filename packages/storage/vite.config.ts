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
        driverProvenance: resolve(import.meta.dirname, "src/internal/driver-provenance.ts"),
      },
      formats: ["es", "cjs"],
      fileName: (format, entryName) => {
        const stem = entryName === "index" ? "index" : "driver-provenance";
        return format === "es" ? `${stem}.js` : `${stem}.cjs`;
      },
    },

    rolldownOptions: {
      external: [
        /^node:/,
        /^@duraxis\//,
        "@nestjs/common",
        "@nestjs/core",
        "reflect-metadata",
        "rxjs",
      ],
    },
  },
});
