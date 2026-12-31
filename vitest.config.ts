import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Only the "@/" import alias from tsconfig.json; everything else is the default.
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
});
