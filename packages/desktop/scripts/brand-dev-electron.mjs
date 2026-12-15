// Renames the development Electron bundle to Noop.app so that macOS names
// development runs "Noop" (privacy prompts, System Settings, Dock) instead of
// "Electron". Electron resolves its binary through path.txt, so every launcher
// (`electron .`, scripts/dev.mjs) picks the renamed bundle up.
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const BUNDLE_ID = 'build.noop.desktop.dev'

// Files in node_modules can be hard links into the pnpm store, so replace
// them instead of writing in place.
function replaceFile(file, content) {
  fs.writeFileSync(`${file}.tmp`, content)
  fs.renameSync(`${file}.tmp`, file)
}

if (process.platform === 'darwin') {
  const require = createRequire(import.meta.url)
  const electronDir = path.dirname(require.resolve('electron/package.json'))
  const stock = path.join(electronDir, 'dist', 'Electron.app')
  const branded = path.join(electronDir, 'dist', 'Noop.app')

  // A stock bundle is present after a fresh install or an Electron upgrade.
  if (fs.existsSync(stock)) {
    fs.rmSync(branded, { recursive: true, force: true })
    fs.renameSync(stock, branded)

    const plist = path.join(branded, 'Contents', 'Info.plist')
    const setKey = (xml, key, value) =>
      xml.replace(
        new RegExp(`(<key>${key}</key>\\s*<string>)[^<]*`),
        `$1${value}`
      )
    let xml = fs.readFileSync(plist, 'utf8')
    xml = setKey(xml, 'CFBundleName', 'Noop')
    xml = setKey(xml, 'CFBundleDisplayName', 'Noop')
    xml = setKey(xml, 'CFBundleIdentifier', BUNDLE_ID)
    replaceFile(plist, xml)

    replaceFile(
      path.join(electronDir, 'path.txt'),
      'Noop.app/Contents/MacOS/Electron'
    )
  }
}
