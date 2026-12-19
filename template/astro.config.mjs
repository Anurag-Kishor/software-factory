import { defineConfig } from "astro/config";
import tailwindcss from "@tailwindcss/vite";
import icon from "astro-icon";

// SITE_BASE lets the deploy workflow publish each portfolio at /<repo>/<slug>/.
export default defineConfig({
  base: process.env.SITE_BASE || "/",
  trailingSlash: "always",
  // astro-icon puts only the icons that a page uses into the HTML, as inline SVG.
  integrations: [icon({ include: { lucide: ["*"], "simple-icons": ["*"] } })],
  vite: { plugins: [tailwindcss()] },
});
