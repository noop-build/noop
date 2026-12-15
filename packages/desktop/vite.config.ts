import path from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import viteReact from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const repoRoot = path.resolve(__dirname, '../..')
const desktopRoot = path.resolve(__dirname)

function desktopRendererProvenance(): Plugin {
  const moduleIds = new Set<string>()
  return {
    name: 'desktop-renderer-provenance',
    moduleParsed(moduleInfo) {
      const normalized = moduleInfo.id.replaceAll('\\', '/')
      if (normalized.includes('/packages/web-client/')) {
        throw new Error(
          `Desktop renderer imported Web-owned source: ${moduleInfo.id}`
        )
      }
      if (
        !normalized.startsWith('\0') &&
        path.isAbsolute(moduleInfo.id)
      ) {
        moduleIds.add(
          path.relative(repoRoot, moduleInfo.id).replaceAll('\\', '/')
        )
      }
    },
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'renderer-source-provenance.json',
        source: `${JSON.stringify(
          {
            schemaVersion: 1,
            owner: 'packages/desktop',
            rendererRoot: path
              .relative(repoRoot, path.join(desktopRoot, 'src/renderer'))
              .replaceAll('\\', '/'),
            modules: [...moduleIds].sort(),
          },
          null,
          2
        )}\n`,
      })
    },
  }
}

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
  plugins: [desktopRendererProvenance(), viteReact(), tailwindcss()],
  build: {
    outDir: path.resolve(__dirname, 'dist/renderer'),
    emptyOutDir: true,
  },
})
