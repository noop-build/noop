import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { View, type AccessibilityActionEvent, type LayoutChangeEvent } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg'
import { hexToHsv, hsvToHex, type Hsv } from '../../src/lib/color/color'
import { TextField } from './text-field/TextField'
import { colors, radii, spacing } from './theme/theme'
import { themedStyleSheet } from './theme/themed-styles'
import { useTheme } from './theme/use-theme'

const HANDLE_SIZE = 28
const AREA_HEIGHT = 168
const HUE_STOPS = ['#ff0000', '#ffff00', '#00ff00', '#00ffff', '#0000ff', '#ff00ff', '#ff0000']
const ACCESSIBILITY_ACTIONS = [{ name: 'increment' }, { name: 'decrement' }]

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

// SVG ids must be unique per picker and free of the colons useId produces.
function useSvgId(name: string) {
  return `${name}${useId().replace(/[^a-zA-Z0-9]/g, '')}`
}

function HueGradient({ id }: { id: string }) {
  return (
    <LinearGradient id={id} x1="0" y1="0" x2="1" y2="0">
      {HUE_STOPS.map((color, index) => (
        <Stop key={index} offset={index / (HUE_STOPS.length - 1)} stopColor={color} />
      ))}
    </LinearGradient>
  )
}

type ColorSwatchProps = {
  /** `#rrggbb`, or null for a rainbow that stands for "any color". */
  color: string | null
  size?: number
}

/** A round color sample, e.g. before a color option in a list. Decorative: the row names it. */
export function ColorSwatch({ color, size = 22 }: ColorSwatchProps) {
  useTheme()
  const gradientId = useSvgId('swatch')
  return (
    <View
      style={[
        styles.swatch,
        // Half the size exactly: iOS draws an oversized radius as an octagon once a border insets the clip.
        { width: size, height: size, borderRadius: size / 2, backgroundColor: color ?? undefined }
      ]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {color === null ? (
        <Svg width="100%" height="100%">
          <Defs>
            <HueGradient id={gradientId} />
          </Defs>
          <Rect width="100%" height="100%" fill={`url(#${gradientId})`} />
        </Svg>
      ) : null}
    </View>
  )
}

type ColorPickerProps = {
  /** The current color, `#rrggbb` in any case. */
  value: string
  /** Called with a lowercase `#rrggbb` when a drag ends, an adjust action runs or a full hex is typed. */
  onChange: (hex: string) => void
  /** Spoken name of the saturation and brightness area. */
  areaLabel: string
  /** Spoken name of the hue slider. */
  hueLabel: string
  /** Spoken name of the hex field. */
  hexLabel: string
}

/**
 * A classic color picker: a saturation/brightness area, a hue slider and a `#RRGGBB` field.
 * Hue is kept locally, so it survives grays, black and white; it resyncs only when `value`
 * changes from outside. Drags follow the finger inside the picker and report once on release.
 */
export function ColorPicker({ value, onChange, areaLabel, hueLabel, hexLabel }: ColorPickerProps) {
  useTheme()
  const [hsv, setHsv] = useState<Hsv>(() => hexToHsv(value) ?? { h: 0, s: 0, v: 0 })
  const hsvRef = useRef(hsv)
  const emitted = useRef(value.toLowerCase())
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  // The hex field's text while the person edits it; null shows the current color.
  const [draft, setDraft] = useState<string | null>(null)
  const areaSize = useRef({ width: 1, height: AREA_HEIGHT })
  const hueWidth = useRef(1)
  const areaGradientX = useSvgId('area-x')
  const areaGradientY = useSvgId('area-y')
  const hueGradient = useSvgId('hue')

  useEffect(() => {
    const next = value.toLowerCase()
    if (next === emitted.current) return
    emitted.current = next
    const parsed = hexToHsv(next)
    if (parsed) {
      hsvRef.current = parsed
      setHsv(parsed)
    }
  }, [value])

  const gestures = useMemo(() => {
    const show = (next: Hsv) => {
      hsvRef.current = next
      setHsv(next)
      // Any other way of picking replaces what was typed.
      setDraft(null)
    }
    const emit = () => {
      const hex = hsvToHex(hsvRef.current)
      if (hex === emitted.current) return
      emitted.current = hex
      onChangeRef.current(hex)
    }
    const moveArea = (x: number, y: number) => {
      const { width, height } = areaSize.current
      show({
        ...hsvRef.current,
        s: clamp(x / width, 0, 1) * 100,
        v: (1 - clamp(y / height, 0, 1)) * 100
      })
    }
    const moveHue = (x: number) => {
      show({ ...hsvRef.current, h: clamp(x / hueWidth.current, 0, 1) * 360 })
    }
    // minDistance 0 takes the touch at once, so a tap picks too and the sheet's own drag, scroll
    // and dismiss gestures are cancelled before they can start. Callbacks run on the JS thread:
    // the picker re-renders itself only.
    const pan = () => Gesture.Pan().runOnJS(true).minDistance(0).shouldCancelWhenOutside(false)
    return {
      area: pan()
        .onBegin((e) => moveArea(e.x, e.y))
        .onUpdate((e) => moveArea(e.x, e.y))
        .onFinalize(emit),
      hue: pan()
        .onBegin((e) => moveHue(e.x))
        .onUpdate((e) => moveHue(e.x))
        .onFinalize(emit),
      adjust: (patch: (current: Hsv) => Partial<Hsv>) => {
        show({ ...hsvRef.current, ...patch(hsvRef.current) })
        emit()
      },
      typeHex: (text: string) => {
        const parsed = hexToHsv(text)
        if (parsed) {
          show(parsed)
          emit()
        }
        setDraft(text)
      }
    }
  }, [])

  const step = (event: AccessibilityActionEvent) =>
    event.nativeEvent.actionName === 'increment' ? 10 : -10

  const hex = hsvToHex(hsv)
  const hueHex = hsvToHex({ h: hsv.h, s: 100, v: 100 })

  return (
    <View style={styles.picker}>
      <GestureDetector gesture={gestures.area}>
        <View
          style={styles.area}
          onLayout={(event: LayoutChangeEvent) => {
            const { width, height } = event.nativeEvent.layout
            areaSize.current = { width: width || 1, height: height || 1 }
          }}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={areaLabel}
          accessibilityValue={{ text: hex.toUpperCase() }}
          accessibilityActions={ACCESSIBILITY_ACTIONS}
          onAccessibilityAction={(event) => {
            const delta = step(event)
            gestures.adjust((current) => ({ v: clamp(Math.round(current.v) + delta, 0, 100) }))
          }}
        >
          <View style={styles.areaClip} pointerEvents="none">
            <Svg width="100%" height="100%">
              <Defs>
                <LinearGradient id={areaGradientX} x1="0" y1="0" x2="1" y2="0">
                  <Stop offset={0} stopColor="#ffffff" stopOpacity={1} />
                  <Stop offset={1} stopColor="#ffffff" stopOpacity={0} />
                </LinearGradient>
                <LinearGradient id={areaGradientY} x1="0" y1="0" x2="0" y2="1">
                  <Stop offset={0} stopColor="#000000" stopOpacity={0} />
                  <Stop offset={1} stopColor="#000000" stopOpacity={1} />
                </LinearGradient>
              </Defs>
              <Rect width="100%" height="100%" fill={hueHex} />
              <Rect width="100%" height="100%" fill={`url(#${areaGradientX})`} />
              <Rect width="100%" height="100%" fill={`url(#${areaGradientY})`} />
            </Svg>
          </View>
          <View
            pointerEvents="none"
            style={[
              styles.handle,
              { left: `${hsv.s}%`, top: `${100 - hsv.v}%`, backgroundColor: hex }
            ]}
          />
        </View>
      </GestureDetector>

      <GestureDetector gesture={gestures.hue}>
        <View
          style={styles.hue}
          hitSlop={{ top: 8, bottom: 8 }}
          onLayout={(event: LayoutChangeEvent) => {
            hueWidth.current = event.nativeEvent.layout.width || 1
          }}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={hueLabel}
          accessibilityValue={{ text: `${Math.round(hsv.h)}°` }}
          accessibilityActions={ACCESSIBILITY_ACTIONS}
          onAccessibilityAction={(event) => {
            const delta = step(event)
            gestures.adjust((current) => ({ h: clamp(Math.round(current.h) + delta, 0, 360) }))
          }}
        >
          <View style={styles.hueTrack} pointerEvents="none">
            <Svg width="100%" height="100%">
              <Defs>
                <HueGradient id={hueGradient} />
              </Defs>
              <Rect width="100%" height="100%" fill={`url(#${hueGradient})`} />
            </Svg>
          </View>
          <View
            pointerEvents="none"
            style={[
              styles.handle,
              styles.hueHandle,
              { left: `${(hsv.h / 360) * 100}%`, backgroundColor: hueHex }
            ]}
          />
        </View>
      </GestureDetector>

      <View style={styles.hexRow}>
        <ColorSwatch color={hex} size={44} />
        <TextField
          style={styles.hexField}
          monospace
          value={draft ?? hex.toUpperCase()}
          onChangeText={gestures.typeHex}
          onBlur={() => setDraft(null)}
          accessibilityLabel={hexLabel}
          autoCapitalize="characters"
          autoCorrect={false}
          spellCheck={false}
          autoComplete="off"
          returnKeyType="done"
        />
      </View>
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  picker: { gap: spacing.lg },
  // Margins leave room for the handle where it overhangs the area's edges.
  area: { height: AREA_HEIGHT, marginHorizontal: HANDLE_SIZE / 2, marginTop: HANDLE_SIZE / 2 },
  areaClip: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderRadius: radii.control,
    overflow: 'hidden'
  },
  // The ring sits on the picked colors, not on a theme surface: white with a dark edge reads on all of them.
  handle: {
    position: 'absolute',
    width: HANDLE_SIZE,
    height: HANDLE_SIZE,
    marginLeft: -HANDLE_SIZE / 2,
    marginTop: -HANDLE_SIZE / 2,
    borderRadius: HANDLE_SIZE / 2,
    borderWidth: 3,
    borderColor: '#ffffff',
    shadowColor: '#000000',
    shadowOpacity: 0.35,
    shadowRadius: 2,
    shadowOffset: { width: 0, height: 0 },
    elevation: 2
  },
  hue: { height: HANDLE_SIZE, marginHorizontal: HANDLE_SIZE / 2, justifyContent: 'center' },
  hueTrack: { height: 12, borderRadius: radii.pill, overflow: 'hidden' },
  hueHandle: { top: 0, marginTop: 0 },
  // Lines up with the area, and keeps the field's focus ring clear of a clipping scroll view.
  hexRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginHorizontal: HANDLE_SIZE / 2
  },
  hexField: { flex: 1 },
  swatch: {
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.borderSubtle
  }
}))
