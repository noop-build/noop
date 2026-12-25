import { useEffect } from 'react'
import { View } from 'react-native'
import Animated, {
  cancelAnimation,
  Easing,
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
  type SharedValue
} from 'react-native-reanimated'
import { NoopLogo } from '../../components/NoopLogo'
import { useReducedMotionEnabled } from '@noop-ui/mobile/platform/use-reduced-motion'
import { colors, radii } from '@noop-ui/mobile/theme/theme'
import { themedStyleSheet } from '@noop-ui/mobile/theme/themed-styles'
import { useMobileColorScheme } from '../../theme/use-mobile-color-scheme'

const LOOP_MS = 3600
/** The "connected" frame shown without a loop under Reduce Motion. */
const STATIC_PROGRESS = 0.8
const STROKE = 1.75
const SCAN_TRAVEL = 52
// macOS window buttons; the same in light and dark, unlike the theme's status colours.
const WINDOW_LIGHTS = ['#ff5f57', '#febc2e', '#28c840']
// Avatar colours and name widths of the bots that appear on the phone once connected.
const BOT_ROWS = [
  { avatar: '#5b8def', width: 13 },
  { avatar: '#b07cf0', width: 9 },
  { avatar: '#f0a23b', width: 11 }
]
// A QR-like 5x5 pattern; 1 is a filled cell.
const QR_PATTERN = [
  [1, 1, 0, 1, 1],
  [1, 0, 1, 0, 1],
  [0, 1, 1, 1, 0],
  [1, 0, 1, 0, 0],
  [1, 1, 0, 1, 1]
]

type Variant = 'pair' | 'reconnect'

/** Fades everything out at the end of the loop so it restarts cleanly. */
function fadeOut(p: number): number {
  'worklet'
  return interpolate(p, [0.9, 1], [1, 0], Extrapolation.CLAMP)
}

/** Decorative loop: a phone linking to a desktop. `pair` scans a QR code, `reconnect` reaches out to open Noop. */
export function DesktopConnectAnimation({ variant }: { variant: Variant }) {
  useMobileColorScheme()
  const reducedMotion = useReducedMotionEnabled() === true
  const progress = useSharedValue(reducedMotion ? STATIC_PROGRESS : 0)

  useEffect(() => {
    cancelAnimation(progress)
    if (reducedMotion) {
      progress.value = STATIC_PROGRESS
      return
    }
    progress.value = 0
    progress.value = withRepeat(withTiming(1, { duration: LOOP_MS, easing: Easing.linear }), -1)
    return () => cancelAnimation(progress)
  }, [progress, reducedMotion])

  const contentStyle = useAnimatedStyle(() => {
    const p = progress.value
    return {
      opacity: interpolate(p, [0, 0.2], [0, 1], Extrapolation.CLAMP) * fadeOut(p),
      transform: [{ scale: interpolate(p, [0, 0.2], [0.85, 1], Extrapolation.CLAMP) }]
    }
  }, [progress])
  const scanStyle = useAnimatedStyle(() => {
    const p = progress.value
    return {
      opacity: interpolate(p, [0.18, 0.22, 0.5, 0.55], [0, 1, 1, 0], Extrapolation.CLAMP),
      transform: [
        { translateY: interpolate(p, [0.2, 0.55], [0, SCAN_TRAVEL], Extrapolation.CLAMP) }
      ]
    }
  }, [progress])

  return (
    <View
      style={styles.root}
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      pointerEvents="none"
    >
      <View style={styles.phone}>
        <View style={styles.island} />
        {BOT_ROWS.map((row, index) => (
          <BotRow key={index} progress={progress} index={index} row={row} />
        ))}
        <View style={styles.homeBar} />
        {variant === 'pair' ? <Animated.View style={[styles.scanLine, scanStyle]} /> : null}
      </View>
      <View style={styles.dots}>
        {[0, 1, 2].map((index) => (
          <LinkDot
            key={index}
            progress={progress}
            // Dots light from the device that starts the link: the phone for reconnect, the desktop for pair.
            order={variant === 'pair' ? 2 - index : index}
          />
        ))}
      </View>
      <View style={styles.desktop}>
        <View style={styles.monitor}>
          <View style={styles.titleBar}>
            <View style={[styles.light, { backgroundColor: WINDOW_LIGHTS[0] }]} />
            <View style={[styles.light, { backgroundColor: WINDOW_LIGHTS[1] }]} />
            <View style={[styles.light, { backgroundColor: WINDOW_LIGHTS[2] }]} />
          </View>
          <View style={styles.window}>
            <View style={styles.sidebar}>
              <View style={[styles.sidebarLine, { width: 12 }]} />
              <View style={[styles.sidebarLine, { width: 9 }]} />
              <View style={[styles.sidebarLine, { width: 11 }]} />
            </View>
            <View style={styles.windowMain}>
              <Animated.View style={contentStyle}>
                {variant === 'pair' ? <QrGlyph /> : <NoopLogo size={22} />}
              </Animated.View>
            </View>
          </View>
        </View>
        <View style={styles.neck} />
        <View style={styles.base} />
      </View>
    </View>
  )
}

function LinkDot({ progress, order }: { progress: SharedValue<number>; order: number }) {
  useMobileColorScheme()
  const litStyle = useAnimatedStyle(() => {
    const p = progress.value
    const start = 0.2 + order * 0.1
    return {
      opacity: interpolate(p, [start, start + 0.08], [0, 1], Extrapolation.CLAMP) * fadeOut(p)
    }
  }, [progress, order])
  const linkedStyle = useAnimatedStyle(() => {
    const p = progress.value
    return { opacity: interpolate(p, [0.55, 0.65], [0, 1], Extrapolation.CLAMP) * fadeOut(p) }
  }, [progress])
  return (
    <View style={styles.dot}>
      <Animated.View style={[styles.dotLit, litStyle]} />
      <Animated.View style={[styles.dotLit, styles.dotLinked, linkedStyle]} />
    </View>
  )
}

/** One row of the bots list that fills the phone once the link is up. */
function BotRow(props: {
  progress: SharedValue<number>
  index: number
  row: { avatar: string; width: number }
}) {
  useMobileColorScheme()
  const { progress, index, row } = props
  const style = useAnimatedStyle(() => {
    const p = progress.value
    const start = 0.58 + index * 0.05
    return {
      opacity: interpolate(p, [start, start + 0.08], [0, 1], Extrapolation.CLAMP) * fadeOut(p),
      transform: [
        { translateY: interpolate(p, [start, start + 0.08], [3, 0], Extrapolation.CLAMP) }
      ]
    }
  }, [progress, index])
  return (
    <Animated.View style={[styles.botRow, { top: 13 + index * 11 }, style]}>
      <View style={[styles.botAvatar, { backgroundColor: row.avatar }]} />
      <View style={[styles.botLine, { width: row.width }]} />
    </Animated.View>
  )
}

function QrGlyph() {
  useMobileColorScheme()
  return (
    <View style={styles.qr}>
      {QR_PATTERN.map((row, rowIndex) => (
        <View key={rowIndex} style={styles.qrRow}>
          {row.map((cell, cellIndex) => (
            <View key={cellIndex} style={[styles.qrCell, cell === 1 && styles.qrCellFilled]} />
          ))}
        </View>
      ))}
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  root: {
    width: 220,
    height: 96,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14
  },
  phone: {
    width: 34,
    height: 62,
    borderWidth: STROKE,
    borderColor: colors.textMuted,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden'
  },
  scanLine: {
    position: 'absolute',
    top: 3,
    left: 4,
    right: 4,
    height: 1.5,
    borderRadius: radii.pill,
    backgroundColor: colors.accent
  },
  botRow: { position: 'absolute', left: 5, flexDirection: 'row', alignItems: 'center', gap: 3 },
  botAvatar: { width: 6, height: 6, borderRadius: radii.pill },
  botLine: { height: 2, borderRadius: radii.pill, backgroundColor: colors.textMuted },
  dots: { flexDirection: 'row', gap: 6 },
  dot: {
    width: 6,
    height: 6,
    borderRadius: radii.pill,
    backgroundColor: colors.translucentFill
  },
  dotLit: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    borderRadius: radii.pill,
    backgroundColor: colors.accent
  },
  dotLinked: { backgroundColor: colors.statusGreen },
  desktop: { alignItems: 'center' },
  monitor: {
    width: 92,
    height: 60,
    borderWidth: STROKE,
    borderColor: colors.textMuted,
    borderRadius: 8,
    overflow: 'hidden'
  },
  titleBar: {
    height: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2.5,
    paddingLeft: 5,
    borderBottomWidth: 1,
    borderBottomColor: colors.translucentFill
  },
  light: { width: 3.5, height: 3.5, borderRadius: radii.pill },
  window: { flex: 1, flexDirection: 'row' },
  sidebar: {
    width: 20,
    paddingTop: 5,
    paddingLeft: 4,
    gap: 4,
    borderRightWidth: 1,
    borderRightColor: colors.translucentFill
  },
  sidebarLine: { height: 2, borderRadius: radii.pill, backgroundColor: colors.translucentFill },
  windowMain: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  island: {
    position: 'absolute',
    top: 4,
    width: 10,
    height: 3,
    borderRadius: radii.pill,
    backgroundColor: colors.textMuted
  },
  homeBar: {
    position: 'absolute',
    bottom: 4,
    width: 12,
    height: 2,
    borderRadius: radii.pill,
    backgroundColor: colors.textMuted
  },
  neck: {
    width: 14,
    height: 7,
    borderLeftWidth: STROKE,
    borderRightWidth: STROKE,
    borderColor: colors.textMuted
  },
  base: { width: 40, height: STROKE, borderRadius: radii.pill, backgroundColor: colors.textMuted },
  qr: { gap: 1 },
  qrRow: { flexDirection: 'row', gap: 1 },
  qrCell: { width: 4, height: 4 },
  qrCellFilled: { backgroundColor: colors.textPrimary }
}))
