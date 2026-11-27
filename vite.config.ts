import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { cpSync, existsSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";

// pdf.js needs its standard fonts, character maps and image decoders at runtime. They are copied
// into public/pdfjs so Deck renders every PDF by itself, with nothing taken from the system.
function pdfjsAssets(): Plugin {
  return {
    name: "deck-pdfjs-assets",
    buildStart() {
      const from = "node_modules/pdfjs-dist";
      for (const dir of ["standard_fonts", "cmaps", "wasm"]) {
        const to = `public/pdfjs/${dir}`;
        if (!existsSync(to)) cpSync(`${from}/${dir}`, to, { recursive: true, filter: (f) => !/quickjs/.test(f) });
      }
    },
  };
}

export default defineConfig({
  plugins: [pdfjsAssets(), react(), tailwindcss()],
  clearScreen: false,
  server: { port: 1430, strictPort: true, host: "127.0.0.1", watch: { ignored: ["**/src-tauri/**"] } },
  build: { target: "es2022", sourcemap: false, chunkSizeWarningLimit: 1500 },
});
