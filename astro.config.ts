import { defineConfig } from "astro/config";
import tailwindcss from "@tailwindcss/vite";
import sitemap from "@astrojs/sitemap";
import icon from "astro-icon";

export default defineConfig({
  site: "https://raginggrannies.org",
  integrations: [
    sitemap({
      filter: (page) => !page.includes("/your-gaggle-site/") && !page.includes("/uncon/upload/") &&
        !page.includes("/uncon/planning/") && !page.includes("/uncon/memories/"),
    }),
    icon(),
  ],
  vite: {
    plugins: [tailwindcss()],
  },
});
