import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  View,
  Pressable,
  useWindowDimensions,
  ScrollView,
  Keyboard,
  Modal,
  Platform,
  type ScrollViewInstance
} from 'react-native'
import { GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler'
import Animated, { useSharedValue, useAnimatedStyle, withTiming } from 'react-native-reanimated'
import { spacing } from '../theme/theme'
import { useTheme } from '../theme/use-theme'
import { resolveSheetFillHeight } from './sheet-fill-height'
import { resolveSheetKeyboardInset } from './sheet-keyboard-inset'
import { AutoHeight } from '../AutoHeight'
import { hostOs } from '../platform/host-os'
import {
  sheetOffset,
  sheetScrim,
  sheetTravel
} from './sheet-drag-motion'
import { sheetStyles as styles } from './sheet-styles'
import {
  useSheetModalHost,
  useSheetModalHostBackClaim
} from './sheet-modal-host-scope'
import { sheetHost } from './sheet-host'
import { hideSheet, showSheet, useSheetDrag } from './use-sheet-drag'
import { useSheetReducedMotion } from './sheet-constants'

// The grabber row above the content: its padding plus the 5 pt bar.
const HANDLE_AREA_HEIGHT = spacing.sm + 5 + spacing.md

export type MountedSheetProps = {
  visible: boolean
  onClose: () => void
  onHidden: () => void
  children: ReactNode
  dragContentToDismiss?: boolean
  contentScrollable?: boolean
  fillAvailable?: boolean
  // Pinned-under sheet preserves size but must not receive touches, backdrop or keyboard lift.
  interactive?: boolean
  /** False holds the sheet up while it works: Back, the backdrop and drags leave it in place. */
  dismissible?: boolean
  zIndex?: number
  /** When this changes to a non-null value the content scrolls back to its top, e.g. a new page. */
  scrollResetKey?: string | null
}

export function MountedSheet({
  visible,
  onClose,
  onHidden,
  children,
  dragContentToDismiss = true,
  contentScrollable = true,
  fillAvailable = false,
  interactive = true,
  dismissible = true,
  zIndex = 1000,
  scrollResetKey = null
}: MountedSheetProps) {
  useTheme()
  const host = sheetHost()
  const dismissLabel = host.useDismissLabel()
  const progress = useSharedValue(0)
  const fade = useSharedValue(0)
  const reducedMotion = useSheetReducedMotion()
  const motion = useMemo(() => ({ progress, fade, reducedMotion }), [progress, fade, reducedMotion])
  const keyboardOffset = useSharedValue(0)
  const scrollOffsetY = useSharedValue(0)
  const scrollRef = useRef<ScrollViewInstance>(null)
  useEffect(() => {
    if (scrollResetKey !== null) {
      scrollRef.current?.scrollTo({ y: 0, animated: false })
      scrollOffsetY.value = 0
    }
  }, [scrollOffsetY, scrollResetKey])
  // Use React layout inset for fill height shrink plus lift; translation alone can cross status-bar gap.
  const [keyboardInset, setKeyboardInset] = useState(0)
  const { height: screenHeight } = useWindowDimensions()
  const sheetHeight = useSharedValue(screenHeight)
  const insets = host.useWindowInsets()
  // Cap/center tablet width while retaining phone’s bottom anchor and drag/keyboard transforms.
  const { isWideLayout, modalMaxWidth } = host.useWideLayout()
  const insideModalHost = useSheetModalHost() !== null
  const fillHeight = fillAvailable
    ? resolveSheetFillHeight({
        screenHeight,
        topInset: insets.top,
        keyboardInset,
        topGap: spacing.lg
      })
    : undefined

  // Remount on picker handback to heal stale native view binding; unchanged/nudged shared-value writes cannot repaint (device-verified).
  // Pinned sheet holds target progress while covered; seed fresh view from authoritative shared values because swap 166ms precedes enter animation 180ms.
  const [windowEpoch, setWindowEpoch] = useState(0)
  const wasInteractiveRef = useRef(interactive)
  useEffect(() => {
    const tookWindowBack = visible && interactive && !wasInteractiveRef.current
    wasInteractiveRef.current = interactive
    if (!tookWindowBack) {
      return
    }
    showSheet(motion)
    // Pages have no native binding to heal, and a remount there paints one empty frame of the sheet.
    if (Platform.OS !== 'web') {
      setWindowEpoch((epoch) => epoch + 1)
    }
  }, [interactive, visible])

  useEffect(() => {
    // Both directions run from wherever the sheet is, so a reopen mid-close never jumps.
    if (visible) {
      scrollOffsetY.value = 0
      showSheet(motion)
    } else {
      Keyboard.dismiss()
      setKeyboardInset(0)
      hideSheet(motion, onHidden)
    }
  }, [onHidden, visible])

  // Use keyboard seam events: iOS Modal ignores KAV and Android useAnimatedKeyboard needs adjustNothing; page seam uses shell measurements.
  useEffect(() => {
    // Only top interactive sheet owns keyboard inset/lift; pinned-under sheet stays laid out without moving.
    if (!visible || !interactive) {
      keyboardOffset.value = 0
      setKeyboardInset(0)
      return
    }

    function applyKeyboardHeight(keyboardHeight: number, duration = 0): void {
      const inset = resolveSheetKeyboardInset({
        keyboardHeight,
        bottomInset: insets.bottom,
        fillAvailable,
        platform: hostOs()
      })
      setKeyboardInset(inset)
      if (duration > 0) {
        keyboardOffset.value = withTiming(inset, { duration })
      } else {
        keyboardOffset.value = inset
      }
    }

    // Seed fill sheets (autoFocus may precede listeners) and page sheets (focus moving under an open IME sends no event); native content sheets own a Modal window, where stale metrics would stick.
    if (fillAvailable || Platform.OS === 'web') {
      const existing = host.currentKeyboardHeight()
      if (existing > 0) {
        applyKeyboardHeight(existing)
      }
    }

    const unsubscribe = host.subscribeKeyboard(
      (height, duration) => {
        applyKeyboardHeight(height, duration || 250)
      },
      (duration) => {
        setKeyboardInset(0)
        keyboardOffset.value = withTiming(0, { duration: duration || 250 })
      }
    )

    return () => {
      unsubscribe()
      keyboardOffset.value = 0
      setKeyboardInset(0)
    }
  }, [visible, interactive, insets.bottom, fillAvailable])

  const dismiss = useCallback(() => {
    // Never restart hide mid-close: cancellation prevents onHidden and leaves invisible Modal swallowing taps (Android Back).
    if (!visible || !dismissible) {
      return
    }
    Keyboard.dismiss()
    hideSheet(motion, onClose)
  }, [dismissible, onClose, motion, visible])

  // Top interactive sheet claims native/shell Back so Android closes drawer rather than screen; pinned-under sheet never owns key.
  host.useBackClaim(
    visible && interactive
      ? () => {
          dismiss()
          return true
        }
      : null
  )
  useSheetModalHostBackClaim(visible && interactive ? dismiss : null)

  const { scrollHandler, scrollGesture, handlePanGesture, contentPanGesture } = useSheetDrag(
    { ...motion, sheetHeight, screenHeight, scrollOffsetY, onDismiss: onClose, dismissible }
  )

  const drawerStyle = useAnimatedStyle(() => {
    // Fill layout already shrinks/lifts via inset and marginBottom; subtracting keyboardOffset again hides dock under keys.
    const keyboardShift = fillAvailable ? 0 : keyboardOffset.value
    const travel = sheetTravel(sheetHeight.value, screenHeight)
    return {
      opacity: fade.value,
      transform: [{ translateY: sheetOffset(progress.value, travel) - keyboardShift }]
    }
  }, [progress, fade, keyboardOffset, screenHeight, fillAvailable, sheetHeight])

  const backdropStyle = useAnimatedStyle(() => {
    const travel = sheetTravel(sheetHeight.value, screenHeight)
    return { opacity: fade.value * sheetScrim(progress.value, travel, sheetHeight.value) }
  }, [progress, fade, sheetHeight, screenHeight])

  // Use full-screen native Modal (own/shared) to escape nested ScrollView clipping; progress drives animationType:none so exit finishes before unmount.
  const handle = (
    <GestureDetector gesture={handlePanGesture}>
      <Animated.View
        style={styles.handleHitArea}
        accessibilityRole="button"
        accessibilityLabel={dismissLabel}
      >
        <View style={styles.handle} />
      </Animated.View>
    </GestureDetector>
  )

  const content = !contentScrollable ? (
    <View style={[styles.staticContent, fillAvailable && styles.staticContentFill]}>
      {children}
    </View>
  ) : dragContentToDismiss ? (
    <GestureDetector gesture={contentPanGesture}>
      <Animated.View collapsable={false} style={styles.scrollFrame}>
        <GestureDetector gesture={scrollGesture}>
          <Animated.ScrollView
            ref={scrollRef}
            bounces={false}
            keyboardShouldPersistTaps="handled"
            onScroll={scrollHandler}
            scrollEventThrottle={16}
            showsVerticalScrollIndicator={false}
          >
            {children}
          </Animated.ScrollView>
        </GestureDetector>
      </Animated.View>
    </GestureDetector>
  ) : (
    <ScrollView
      ref={scrollRef}
      bounces={false}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
    >
      {children}
    </ScrollView>
  )

  // A content-sized sheet rides the keyboard by translation, so its cap gives that lift back; fill sheets shrink via fillHeight.
  const sheetMaxHeight = Math.max(
    0,
    screenHeight - insets.top - spacing.lg - (fillAvailable ? 0 : keyboardInset)
  )
  // Content-sized sheets ease to a new height when what they show changes; fill sheets have a fixed one.
  const contentCap = Math.max(0, sheetMaxHeight - (insets.bottom + spacing.lg) - HANDLE_AREA_HEIGHT)
  const body = (
    <>
      {handle}
      {fillAvailable ? content : <AutoHeight maxHeight={contentCap}>{content}</AutoHeight>}
    </>
  )

  const overlay = (
    <Animated.View
      pointerEvents={visible && interactive ? 'auto' : 'none'}
      style={[styles.overlay, { zIndex, elevation: zIndex }]}
      accessibilityViewIsModal={interactive}
      aria-modal={interactive}
    >
      <GestureHandlerRootView style={styles.root}>
        {/* A pinned-under sheet keeps its dim, so a sheet stacked over it deepens the dim instead of flashing it. */}
        <Animated.View style={[styles.backdrop, backdropStyle]}>
          {interactive ? <Pressable style={styles.backdropPressable} onPress={dismiss} /> : null}
        </Animated.View>

        <View
          style={[
            styles.anchor,
            isWideLayout && styles.anchorWide,
            { paddingLeft: insets.left, paddingRight: insets.right }
          ]}
          pointerEvents="box-none"
        >
          <Animated.View
            // Why: remount per window hand-back — see the windowEpoch effect.
            key={windowEpoch}
            // The sheet names itself so a check can find it without reading its styling.
            testID="bottom-drawer-sheet"
            style={[
              styles.drawer,
              fillAvailable ? styles.drawerFill : null,
              {
                width: '100%',
                maxWidth: isWideLayout ? modalMaxWidth : undefined,
                maxHeight: sheetMaxHeight,
                // Fill shrinks height and adds marginBottom to align bottom above keys; content-sized mode retains translateY shift.
                height: fillHeight,
                marginBottom: fillAvailable ? keyboardInset : 0,
                paddingBottom:
                  fillAvailable && keyboardInset > 0 ? spacing.sm : insets.bottom + spacing.lg
              },
              drawerStyle
            ]}
            onLayout={(event) => {
              sheetHeight.value = event.nativeEvent.layout.height
            }}
          >
            {body}
            <View style={styles.bottomExtension} />
          </Animated.View>
        </View>
      </GestureHandlerRootView>
    </Animated.View>
  )

  // Shared host owns sole Modal/Android Back; nested Modal would restore iOS presentation race.
  if (insideModalHost) {
    return overlay
  }

  return (
    <Modal visible transparent animationType="none" statusBarTranslucent onRequestClose={dismiss}>
      {overlay}
    </Modal>
  )
}
