import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'

type PanEvent = { x: number; y: number }
type PanHandlers = {
  onBegin?: (event: PanEvent) => void
  onUpdate?: (event: PanEvent) => void
  onFinalize?: () => void
}

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View',
  StyleSheet: { create: <T,>(styles: T) => styles, absoluteFill: {} }
}))
// Each Pan keeps its handlers on the object GestureDetector receives, so a test can drive it.
vi.mock('react-native-gesture-handler', () => {
  const Pan = () => {
    const handlers: PanHandlers = {}
    const chain: Record<string, unknown> = { handlers }
    for (const method of ['runOnJS', 'minDistance', 'shouldCancelWhenOutside']) {
      chain[method] = () => chain
    }
    for (const method of ['onBegin', 'onUpdate', 'onFinalize'] as const) {
      chain[method] = (handler: never) => {
        handlers[method] = handler
        return chain
      }
    }
    return chain
  }
  return { Gesture: { Pan }, GestureDetector: 'GestureDetector' }
})

import { ColorPicker } from './ColorPicker'

let renderer: ReactTestRenderer | null = null

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

function renderPicker(value = '#3366cc') {
  const onChange = vi.fn()
  act(() => {
    renderer = create(
      <ColorPicker
        value={value}
        onChange={onChange}
        areaLabel="Saturation and brightness"
        hueLabel="Hue"
        hexLabel="Hex color"
      />
    )
  })
  return onChange
}

function root() {
  if (renderer === null) throw new Error('not rendered')
  return renderer.root
}

function hexInput(): ReactTestInstance {
  return root().find((node) => (node.type as unknown) === 'TextInput')
}

function byLabel(label: string): ReactTestInstance {
  return root().find(
    (node) => typeof node.type === 'string' && node.props.accessibilityLabel === label
  )
}

function panFor(label: string): PanHandlers {
  const detector = root().find(
    (node) =>
      (node.type as unknown) === 'GestureDetector' &&
      node.findAll((child) => child.props.accessibilityLabel === label).length > 0
  )
  return detector.props.gesture.handlers
}

describe('ColorPicker', () => {
  it('applies a full hex with or without #, in any case', () => {
    const onChange = renderPicker()
    act(() => hexInput().props.onChangeText('#AA22'))
    expect(onChange).not.toHaveBeenCalled()
    act(() => hexInput().props.onChangeText('aA2299'))
    expect(onChange).toHaveBeenLastCalledWith('#aa2299')
    act(() => hexInput().props.onBlur())
    expect(hexInput().props.value).toBe('#AA2299')
  })

  it('reverts invalid text on blur', () => {
    const onChange = renderPicker()
    act(() => hexInput().props.onChangeText('#12zz'))
    expect(hexInput().props.value).toBe('#12zz')
    act(() => hexInput().props.onBlur())
    expect(hexInput().props.value).toBe('#3366CC')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('follows a drag live and reports once when it ends', () => {
    const onChange = renderPicker('#ff0000')
    const area = byLabel('Saturation and brightness')
    act(() => area.props.onLayout({ nativeEvent: { layout: { width: 200, height: 100 } } }))
    const pan = panFor('Saturation and brightness')
    act(() => pan.onBegin?.({ x: 200, y: 0 }))
    act(() => pan.onUpdate?.({ x: 100, y: 50 }))
    // Outside the area clamps to the edge.
    act(() => pan.onUpdate?.({ x: -40, y: 500 }))
    expect(onChange).not.toHaveBeenCalled()
    expect(hexInput().props.value).toBe('#000000')
    act(() => pan.onUpdate?.({ x: 200, y: 50 }))
    expect(hexInput().props.value).toBe('#800000')
    act(() => pan.onFinalize?.())
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith('#800000')
  })

  it('keeps the hue through black and adjusts by accessibility actions', () => {
    const onChange = renderPicker('#00ff00')
    const area = byLabel('Saturation and brightness')
    act(() => area.props.onLayout({ nativeEvent: { layout: { width: 200, height: 100 } } }))
    const pan = panFor('Saturation and brightness')
    act(() => pan.onBegin?.({ x: 200, y: 100 }))
    act(() => pan.onFinalize?.())
    expect(onChange).toHaveBeenLastCalledWith('#000000')
    act(() =>
      byLabel('Saturation and brightness').props.onAccessibilityAction({
        nativeEvent: { actionName: 'increment' }
      })
    )
    expect(onChange).toHaveBeenLastCalledWith('#001a00')
    act(() => byLabel('Hue').props.onAccessibilityAction({ nativeEvent: { actionName: 'decrement' } }))
    expect(byLabel('Hue').props.accessibilityValue).toEqual({ text: '110°' })
  })
})
