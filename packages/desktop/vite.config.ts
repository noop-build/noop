import path from 'node:path'
import { defineConfig } from 'vite'
import viteReact from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const repoRoot = path.resolve(__dirname, '../..')

export default defineConfig({
  root: path.resolve(__dirname, 'src/renderer'),
  publicDir: false,
  base: './',
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src/renderer'),
      '@noop-build/unified-agent-runtime/catalog': path.resolve(
        repoRoot,
        'packages/unified-agent-runtime/src/catalog.ts'
      ),
    },
  },
  css: {
    postcss: {
      plugins: [],
    },
  },
  plugins: [viteReact(), tailwindcss()],
  build: {
    outDir: path.resolve(__dirname, 'dist/renderer'),
    emptyOutDir: true,
  },
})
