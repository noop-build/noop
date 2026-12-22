// Writes the still bot avatar marks (`BotAvatar`'s logo, white on the palette tile) as standalone
// SVGs for the native UI: packages/noop-ui/native/assets/avatar-marks/<harness>.svg.
// Run from the repo root: apps/desktop/node_modules/.bin/tsx apps/native/scripts/gen-avatar-marks.mts
import { mkdirSync, writeFileSync } from 'node:fs'
import { DRIVERS } from '../../../packages/noop-ui/src/lib/bot-avatars/drivers/index.ts'
import { LOGOS } from '../../../packages/noop-ui/src/lib/bot-avatars/geometry.ts'

const out = new URL('../../../packages/noop-ui/native/assets/avatar-marks/', import.meta.url)
mkdirSync(out, { recursive: true })
const ids = Object.keys(DRIVERS).filter((id) => Object.hasOwn(LOGOS, id)).sort()
for (const id of ids) {
  const mark = DRIVERS[id].svg(LOGOS[id], 0)
  writeFileSync(new URL(`${id}.svg`, out), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><g fill="#fff" style="color:#fff">${mark}</g></svg>\n`)
}
console.log(ids.join(' '))
