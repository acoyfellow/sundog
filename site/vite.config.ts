import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from "vite"

export default defineConfig({
  root: import.meta.dirname,
  plugins: [tailwindcss()],
  server: {
    host: "127.0.0.1",
    port: 8790,
    strictPort: true
  },
  build: {
    outDir: "dist",
    emptyOutDir: true
  }
})
