import { defineConfig } from "astro/config";
import tailwindcss from "@tailwindcss/vite";

// SITE_BASE lets the deploy workflow publish each portfolio at /<repo>/<slug>/.
export default defineConfig({
  base: process.env.SITE_BASE || "/",
  trailingSlash: "always",
  vite: { plugins: [tailwindcss()] },
});
