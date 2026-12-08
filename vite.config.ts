import { defineConfig } from "vite";

// Configuración recomendada por Tauri: puerto fijo y sin limpiar la pantalla.
export default defineConfig({
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  envPrefix: ["VITE_", "TAURI_ENV_"],
  build: {
    target: "safari15",
    sourcemap: false,
  },
});
