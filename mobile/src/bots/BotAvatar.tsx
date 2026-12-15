import { useMemo } from 'react'
import { Text, View } from 'react-native'
import { SvgXml } from 'react-native-svg'
import { DRIVERS } from '../../../packages/unified-chat-ui/src/lib/bot-avatars/drivers'
import { LOGOS } from '../../../packages/unified-chat-ui/src/lib/bot-avatars/geometry'

// Copied from packages/unified-chat-ui/src/bot-avatar.ts (BOT_AVATAR_PALETTES): [light, dark] tile stops.
// That file imports a workspace package mobile cannot resolve, so the table lives here.
const BOT_AVATAR_PALETTES: Record<string, readonly [string, string]> = {
  coral: ['#FF8A73', '#F04E37'],
  tangerine: ['#FFB25C', '#F07A12'],
  honey: ['#FFD36B', '#E8A40C'],
  lime: ['#B8E05A', '#6BAA18'],
  mint: ['#5EE0B5', '#139C78'],
  teal: ['#4FD3D0', '#0E8C95'],
  sky: ['#6CCBFF', '#1786D9'],
  indigo: ['#8E9BFF', '#4A4FE0'],
  violet: ['#C29BFF', '#7A3FE6'],
  orchid: ['#F49BE3', '#C23FA8'],
  rose: ['#FF8FB0', '#E0346A'],
  graphite: ['#8A93A3', '#3B4150']
}

let uid = 0

function tileMarkup(palette: string, mark: string): string {
  const [hi, lo] = BOT_AVATAR_PALETTES[palette] ?? BOT_AVATAR_PALETTES.graphite!
  const u = ++uid
  return `<svg viewBox="0 0 100 100"><defs><linearGradient id="pg${u}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${hi}"/><stop offset="1" stop-color="${lo}"/></linearGradient></defs><rect x="4" y="4" width="92" height="92" rx="30" fill="url(#pg${u})"/><g fill="#fff">${mark}</g></svg>`
}

// The desktop's static avatar (unified-chat-ui scheduler.ts `avatarMarkup`) without its motion: the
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
    .replaceAll('currentColor', '#fff')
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
          <Text style={{ color: '#fff', fontWeight: '700', fontSize: size * 0.42 }}>
            {props.name.trim().charAt(0).toUpperCase()}
          </Text>
        </View>
      )}
    </View>
  )
}
