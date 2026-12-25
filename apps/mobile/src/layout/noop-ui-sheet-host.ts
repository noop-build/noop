import { setSheetHost } from '@noop-ui/mobile/sheet/sheet-host'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useBackClaim } from '../navigation/use-back-claim'
import { currentSoftKeyboardHeight, subscribeSoftKeyboard } from '../platform/keyboard-occlusion'
import { useResponsiveLayout } from './responsive-layout'
import { useWindowSafeAreaInsets } from './side-safe-area'

function useDismissLabel(): string {
  const t = useMobileTranslation()
  return t('components.mountedBottomDrawer.dismissDrawer', 'Dismiss drawer')
}

// Connects noop-ui sheets to this app's Back handling, keyboard source, window insets and wording.
setSheetHost({
  useBackClaim,
  subscribeKeyboard: subscribeSoftKeyboard,
  currentKeyboardHeight: currentSoftKeyboardHeight,
  useWindowInsets: useWindowSafeAreaInsets,
  useWideLayout: useResponsiveLayout,
  useDismissLabel
})
