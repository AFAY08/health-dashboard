import type { NextConfig } from "next";
import { MOVED } from "./src/lib/moved";

const nextConfig: NextConfig = {
  // Files read at runtime: the project docs (vault/), the Windows sync script and the coach instructions.
  outputFileTracingIncludes: {
    "/api/analysis/instructions": ["./analysis/INSTRUCTIONS.md"],
    "/api/analysis/vault": ["./vault/**/*.md"],
    "/download/vault": ["./vault/**/*.md"],
    "/api/analysis/vault/sync.ps1": ["./scripts/obsidian/coach-sync.ps1"],
  },
  // Every page is private and per-user, so nothing is prerendered or cached on the server.
  // On the phone, a page visited in the last minute reopens instantly from the browser's router
  // cache; any button that saves something (a server action with revalidatePath) clears it.
  experimental: { staleTimes: { dynamic: 60 } },
  // Pages moved in the five-section redesign; old links and bookmarks still work.
  async redirects() {
    return MOVED.map(([source, destination]) => ({ source, destination, permanent: false }));
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
