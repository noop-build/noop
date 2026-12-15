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
      '@noop-build/unified-chat-ui/model': path.resolve(
        repoRoot,
        'packages/unified-chat-ui/src/activity-model.ts'
      ),
      '@noop-build/unified-chat-ui/transport': path.resolve(
        repoRoot,
        'packages/unified-chat-ui/src/transport.ts'
      ),
      '@noop-build/unified-chat-ui': path.resolve(
        repoRoot,
        'packages/unified-chat-ui/src/index.ts'
      ),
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
