import { fileURLToPath } from "node:url";
import { defineConfig, type PluginOption } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig(async ({ command }) => {
  const plugins: PluginOption[] = [react(), tailwindcss()];
  // `vite` (dev) only: an in-memory stand-in for the roast server. Never built.
  if (command === "serve") {
    const { roastMock } = await import("./dev/mockServer.ts");
    plugins.push(roastMock());
  }
  return {
    root: here("."),
    base: "./",
    plugins,
    // shadcn/ui's alias (components.json): `@/` is ui/src/.
    resolve: { alias: { "@": here("./src") } },
    build: { outDir: here("../dist/ui"), emptyOutDir: true },
    server: { host: "127.0.0.1" },
  };
});
