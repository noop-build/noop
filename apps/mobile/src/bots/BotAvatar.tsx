import { useMemo } from 'react'
import { Text, View } from 'react-native'
import { SvgXml } from 'react-native-svg'
import { DRIVERS } from '../../../../packages/noop-ui/src/lib/bot-avatars/drivers'
import { LOGOS } from '../../../../packages/noop-ui/src/lib/bot-avatars/geometry'
import { avatarColors } from '../../../../packages/noop-ui/src/lib/bot-avatars/colors'

// Preset stops and the custom-color rules come from a dependency-free noop-ui file: `palette` is a
// preset name or a custom `#rrggbb`. Anything else draws graphite.
function colorsFor(palette: string) {
  return avatarColors(palette) ?? avatarColors('graphite')!
}

let uid = 0

function tileMarkup(palette: string, mark: string): string {
  const {
    stops: [hi, lo],
    mark: ink
  } = colorsFor(palette)
  const u = ++uid
  return `<svg viewBox="0 0 100 100"><defs><linearGradient id="pg${u}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${hi}"/><stop offset="1" stop-color="${lo}"/></linearGradient></defs><rect x="4" y="4" width="92" height="92" rx="30" fill="url(#pg${u})"/><g fill="${ink}">${mark}</g></svg>`
}

// The desktop's static avatar (noop-ui scheduler.ts `avatarMarkup`) without its motion: the
// harness logo from the same drivers and geometry, on the palette tile. Style attributes only carry
// animation transform origins, so they are dropped.
function logoMarkup(harness: string, palette: string): string | null {
  const driver = Object.hasOwn(DRIVERS, harness) ? DRIVERS[harness] : undefined
  const logo = Object.hasOwn(LOGOS, harness) ? LOGOS[harness] : undefined
  if (!driver || !logo) {
    return null
  }
  const mark = driver
    .svg(logo, ++uid)
    .replace(/\sstyle="[^"]*"/g, '')
    .replaceAll('currentColor', colorsFor(palette).mark)
  return tileMarkup(palette, mark)
}

export function BotAvatar(props: { harness: string; palette: string; name: string; size: number }) {
  const { harness, palette, size } = props
  const logo = useMemo(() => logoMarkup(harness, palette), [harness, palette])
  const tile = useMemo(() => (logo ? null : tileMarkup(palette, '')), [logo, palette])
  return (
    <View style={{ width: size, height: size }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <SvgXml xml={logo ?? tile} width={size} height={size} />
      {logo ? null : (
        <View
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            width: size,
            height: size,
            alignItems: 'center',
            justifyContent: 'center'
          }}
        >
          <Text style={{ color: colorsFor(palette).mark, fontWeight: '700', fontSize: size * 0.42 }}>
            {props.name.trim().charAt(0).toUpperCase()}
          </Text>
        </View>
      )}
    </View>
  )
}
