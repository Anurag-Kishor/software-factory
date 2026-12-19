# Approved packages

These packages are installed in the template. The code agent can use them.
It cannot add other packages. The `approved-packages` check fails the run if
`src/` imports a package that is not in `package.json`.

To add a package to the list: install it in `template/` (`npm install <name>`),
add a row here, and commit `package.json`, `package-lock.json`, and this file.

| Package | Use it for | How to use it |
| --- | --- | --- |
| `tailwindcss` 4 | All styles | Utility classes. Theme colors: `bg`, `fg`, `muted`, `accent`, `card` (for example `text-accent`, `bg-card`). |
| `@tailwindcss/typography` | Long text, such as a bio | Already loaded in `global.css`. Add `class="prose"` (dark theme: `prose prose-invert`). |
| `@fontsource-variable/inter` | Body text (the default font) | Already loaded in `Base.astro`. |
| `@fontsource-variable/space-grotesk` | Modern headings | `import "@fontsource-variable/space-grotesk";` in `Base.astro`, then `style="font-family: 'Space Grotesk Variable'"` or a `--font-*` token in `@theme`. |
| `@fontsource-variable/playfair-display` | Elegant serif headings | Same as above, with `'Playfair Display Variable'`. |
| `@fontsource-variable/jetbrains-mono` | Code and tags | Same as above, with `'JetBrains Mono Variable'`. |
| `astro-icon` with `@iconify-json/lucide` and `@iconify-json/simple-icons` | Icons. Lucide for UI icons (`lucide:mail`, `lucide:arrow-up-right`, `lucide:sun`, `lucide:moon`). Simple Icons for brand logos (`simple-icons:github`, `simple-icons:linkedin`). | `import { Icon } from "astro-icon/components";` then `<Icon name="lucide:mail" class="h-5 w-5" aria-hidden="true" />`. Give an icon-only link an `aria-label`. |
| `motion` | Animations on scroll or on load | In a `<script>`: `import { animate, inView } from "motion";`. Respect `prefers-reduced-motion`. Do not hide content until a script runs; the checks take screenshots. |
| `chart.js` | Charts, for example skill levels, only if the spec has the data | In a `<script>`: `import { Chart, registerables } from "chart.js"; Chart.register(...registerables);`. Give the `<canvas>` a `role="img"` and an `aria-label`. |

## Built-in Astro features (no package needed)

These come with `astro`. Imports that start with `astro:` are always allowed.

| Feature | Use it for | How to use it |
| --- | --- | --- |
| View transitions (`astro:transitions`) | Animated page changes, elements that morph between pages | In `Base.astro`: `import { ClientRouter } from "astro:transitions";` and put `<ClientRouter />` in `<head>`. Give an element on 2 pages the same `transition:name="hero-title"` to morph it. Use `transition:animate="fade"` or `"slide"` for other elements. Scripts that must run after each page change: `document.addEventListener("astro:page-load", () => { ... })`. |
| Images (`astro:assets`) | Optimized images | `import { Image } from "astro:assets";` For remote URLs, set `width` and `height` and keep `alt`. |
| Scoped styles | CSS for 1 component | A `<style>` block in a `.astro` file applies only to that file. Use `<style is:global>` for global CSS. |
| Client scripts | Small browser code | A `<script>` block in a `.astro` file. It is bundled, and it can import the approved packages. |
