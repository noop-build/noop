import { useMemo } from 'react'
import type { ViewStyle } from 'react-native'
import { useResponsiveLayout } from './responsive-layout'
import { useFoldSplit } from './use-fold-split'

/**
 * Width and alignment for a single scrolling column of content. Wide canvases (iPad, an open
 * iPhone Duo) center it at a readable width; in book posture it fills the pane before the fold,
 * so no row or paragraph runs across the crease.
 */
export function useContentColumnStyle(): ViewStyle | null {
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const foldSplit = useFoldSplit()
  const foldPaneWidth = foldSplit?.axis === 'vertical' ? foldSplit.start : null
  return useMemo(() => {
    if (foldPaneWidth !== null) {
      return { maxWidth: foldPaneWidth, width: '100%', alignSelf: 'flex-start' }
    }
    return isWideLayout ? { maxWidth: contentMaxWidth, width: '100%', alignSelf: 'center' } : null
  }, [contentMaxWidth, foldPaneWidth, isWideLayout])
}
