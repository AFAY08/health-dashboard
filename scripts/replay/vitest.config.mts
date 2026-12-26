import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Only for `npm run replay` and `npm run replay:brief`: the CLIs use the app's path aliases.
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("../../src", import.meta.url)),
      "server-only": fileURLToPath(new URL("../../test/server-only-stub.ts", import.meta.url)),
    },
  },
  test: { include: [process.env.REPLAY_CLI ?? "scripts/replay/replay.cli.ts"], root: fileURLToPath(new URL("../..", import.meta.url)), silent: false, testTimeout: 600000 },
});
