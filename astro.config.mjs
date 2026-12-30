import { defineConfig } from "astro/config";
import react from "@astrojs/react";
import contentPolicy from "./scripts/content-policy.mjs";

// Static output into out/, so the Cloudflare Pages deploy command is unchanged.
export default defineConfig({
  site: "https://burkeruder.ai",
  outDir: "./out",
  integrations: [react(), contentPolicy()],
  devToolbar: { enabled: false },
});
