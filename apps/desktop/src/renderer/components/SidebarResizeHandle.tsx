import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react'
import { cn } from '@/lib/utils'
import {
  clampSidebarWidth,
  computeNextSidebarWidth,
} from '../../shared/sidebar-resize'

export type SidebarResizeHandleProps = {
  side: 'left' | 'right'
  label: string
  testId: string
  width: number
  minWidth: number
  maxWidth: number
  defaultWidth: number
  isResizing: boolean
  onResizeStart: (event: ReactMouseEvent<HTMLDivElement>) => void
  onCommitWidth: (width: number) => void
}

export function useCssVarSidebarResize(options: {
  layoutRef: React.RefObject<HTMLElement | null>
  cssVarName: '--left-sidebar-width' | '--right-sidebar-width'
  width: number
  minWidth: number
  getMaxWidth: () => number
  deltaSign: 1 | -1
  onCommitWidth: (width: number) => void
}) {
  const {
    layoutRef,
    cssVarName,
    width,
    minWidth,
    getMaxWidth,
    deltaSign,
    onCommitWidth,
  } = options

  const isResizingRef = useRef(false)
  const startXRef = useRef(0)
  const startWidthRef = useRef(width)
  const draftWidthRef = useRef(width)
  const frameRef = useRef<number | null>(null)
  const overlayRef = useRef<HTMLDivElement | null>(null)
  const [isResizing, setIsResizing] = useState(false)

  const applyCssWidth = useCallback(
    (nextWidth: number) => {
      layoutRef.current?.style.setProperty(cssVarName, `${nextWidth}px`)
    },
    [cssVarName, layoutRef]
  )

  useLayoutEffect(() => {
    if (isResizingRef.current) return
    draftWidthRef.current = width
    applyCssWidth(width)
  }, [applyCssWidth, width])

  const removeDragOverlay = useCallback(() => {
    const overlay = overlayRef.current
    if (overlay?.parentNode) {
      overlay.parentNode.removeChild(overlay)
    }
    overlayRef.current = null
  }, [])

  const resetDocumentStyles = useCallback(() => {
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
    removeDragOverlay()
  }, [removeDragOverlay])

  const stopResize = useCallback(() => {
    if (!isResizingRef.current) return
    isResizingRef.current = false
    setIsResizing(false)

    if (frameRef.current !== null) {
      window.cancelAnimationFrame(frameRef.current)
      frameRef.current = null
    }

    resetDocumentStyles()

    const finalWidth = draftWidthRef.current
    applyCssWidth(finalWidth)
    if (finalWidth !== width) {
      onCommitWidth(finalWidth)
    }
  }, [applyCssWidth, onCommitWidth, resetDocumentStyles, width])

  const handleMouseMove = useCallback(
    (event: MouseEvent) => {
      if (!isResizingRef.current) return
      const nextWidth = computeNextSidebarWidth({
        clientX: event.clientX,
        startX: startXRef.current,
        startWidth: startWidthRef.current,
        deltaSign,
        minWidth,
        maxWidth: getMaxWidth(),
      })
      if (nextWidth === draftWidthRef.current) return
      draftWidthRef.current = nextWidth

      if (frameRef.current !== null) return
      frameRef.current = window.requestAnimationFrame(() => {
        frameRef.current = null
        applyCssWidth(draftWidthRef.current)
      })
    },
    [applyCssWidth, deltaSign, getMaxWidth, minWidth]
  )

  useEffect(() => {
    window.addEventListener('mousemove', handleMouseMove)
    window.addEventListener('mouseup', stopResize)
    window.addEventListener('blur', stopResize)

    return () => {
      window.removeEventListener('mousemove', handleMouseMove)
      window.removeEventListener('mouseup', stopResize)
      window.removeEventListener('blur', stopResize)

      if (frameRef.current !== null) {
        window.cancelAnimationFrame(frameRef.current)
        frameRef.current = null
      }
      isResizingRef.current = false
      resetDocumentStyles()
    }
  }, [handleMouseMove, resetDocumentStyles, stopResize])

  const onResizeStart = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (event.button !== 0) return
      event.preventDefault()
      const currentRendered = clampSidebarWidth(width, minWidth, getMaxWidth())
      isResizingRef.current = true
      setIsResizing(true)
      startXRef.current = event.clientX
      startWidthRef.current = currentRendered
      draftWidthRef.current = currentRendered
      document.body.style.cursor = 'col-resize'
      document.body.style.userSelect = 'none'

      // Keep mousemove/mouseup captured smoothly even when crossing guest <webview> surfaces.
      if (!overlayRef.current) {
        const overlay = document.createElement('div')
        overlay.style.position = 'fixed'
        overlay.style.inset = '0'
        overlay.style.zIndex = '2147483647'
        overlay.style.cursor = 'col-resize'
        overlay.style.background = 'transparent'
        document.body.appendChild(overlay)
        overlayRef.current = overlay
      }
    },
    [getMaxWidth, minWidth, width]
  )

  return { isResizing, onResizeStart }
}

export function SidebarResizeHandle({
  side,
  label,
  testId,
  width,
  minWidth,
  maxWidth,
  defaultWidth,
  isResizing,
  onResizeStart,
  onCommitWidth,
}: SidebarResizeHandleProps) {
  const deltaSign = side === 'left' ? 1 : -1

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 32 : 16
    if (event.key === 'ArrowRight') {
      event.preventDefault()
      onCommitWidth(
        clampSidebarWidth(width + step * deltaSign, minWidth, maxWidth)
      )
      return
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      onCommitWidth(
        clampSidebarWidth(width - step * deltaSign, minWidth, maxWidth)
      )
      return
    }
    if (event.key === 'Home') {
      event.preventDefault()
      onCommitWidth(minWidth)
      return
    }
    if (event.key === 'End') {
      event.preventDefault()
      onCommitWidth(maxWidth)
    }
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={minWidth}
      aria-valuemax={maxWidth}
      aria-valuenow={Math.round(width)}
      tabIndex={0}
      data-testid={testId}
      data-resizing={isResizing}
      onMouseDown={onResizeStart}
      onDoubleClick={() =>
        onCommitWidth(clampSidebarWidth(defaultWidth, minWidth, maxWidth))
      }
      onKeyDown={handleKeyDown}
      className={cn(
        'group/resize absolute top-0 z-20 h-full w-[7px] cursor-col-resize outline-none select-none',
        side === 'left' ? '-right-[3.5px]' : '-left-[3.5px]'
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'pointer-events-none absolute top-0 h-full w-[2px] left-[2.5px] bg-transparent transition-colors',
          'group-hover/resize:bg-primary/60 group-focus-visible/resize:bg-primary/80',
          isResizing && 'bg-primary'
        )}
      />
    </div>
  )
}
