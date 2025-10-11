import { defineConfig } from "@rsbuild/core";
import { pluginReact } from "@rsbuild/plugin-react";

const sourceMap = !!process.env.SOURCE_MAP;
const minify = !!process.env.MINIFY;

export default defineConfig({
  plugins: [pluginReact()],
  dev: {
    progressBar: false,
  },
  performance: {
    printFileSize: false,
    chunkSplit: {
      strategy: "all-in-one",
    },
  },
  output: {
    distPath: {
      root: "./rsbuild-dist",
    },
    minify,
    sourceMap,
  },
});
