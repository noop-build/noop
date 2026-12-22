import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import promptGif from '../assets/full-disk-access/prompt.gif'
import openSettingsGif from '../assets/full-disk-access/open-settings.gif'
import turnOnGif from '../assets/full-disk-access/turn-on.gif'

const DISMISSED_KEY = 'noop.fullDiskAccessTipDismissed'

const SLIDES = [
  {
    image: promptGif,
    title: 'macOS keeps asking for file access',
    text: 'Each time an agent reaches a protected folder such as Desktop, Documents or Downloads, macOS asks again.',
  },
  {
    image: openSettingsGif,
    title: 'Open Full Disk Access',
    text: 'In System Settings, go to Privacy & Security, then Full Disk Access.',
  },
  {
    image: turnOnGif,
    title: 'Turn on Noop',
    text: 'Switch Noop on, then restart Noop. macOS stops asking.',
  },
]

export function FullDiskAccessTip() {
  const [visible, setVisible] = useState(false)
  const [index, setIndex] = useState(0)

  useEffect(() => {
    if (localStorage.getItem(DISMISSED_KEY) === '1') return
    let active = true
    const api = window.noopDesktop.fullDiskAccess
    const unsubscribe = api.onPrompted(() => setVisible(true))
    void api
      .wasPrompted()
      .then((prompted) => {
        if (active && prompted) setVisible(true)
      })
      .catch(() => {})
    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  if (!visible) return null

  const slide = SLIDES[index]
  const last = index === SLIDES.length - 1
  const dismiss = () => {
    localStorage.setItem(DISMISSED_KEY, '1')
    setVisible(false)
  }

  return (
    <aside
      data-testid="full-disk-access-tip"
      aria-live="polite"
      className="relative flex w-88 max-w-[calc(100vw-2rem)] flex-col gap-2.5 rounded-lg border bg-card/95 p-3.5 text-card-foreground shadow-md backdrop-blur"
    >
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        aria-label="Dismiss"
        className="absolute top-1.5 right-1.5"
        onClick={dismiss}
      >
        <X />
      </Button>
      <img
        key={index}
        src={slide.image}
        alt={slide.title}
        className="mt-5 aspect-[7/6] w-full rounded-md bg-muted object-contain"
      />
      {/* All slides share one grid cell so the card keeps the tallest text height. */}
      <div className="grid">
        {SLIDES.map((item, i) => (
          <div
            key={item.title}
            aria-hidden={i !== index}
            className={cn('col-start-1 row-start-1 grid gap-1', i !== index && 'invisible')}
          >
            <strong className="text-xs font-semibold text-foreground">{item.title}</strong>
            <span className="text-[11px] leading-snug text-muted-foreground">{item.text}</span>
          </div>
        ))}
      </div>
      <div className="flex items-center justify-between gap-2">
        <div className="flex gap-1.5">
          {SLIDES.map((item, i) => (
            <button
              key={item.title}
              type="button"
              aria-label={`Step ${i + 1} of ${SLIDES.length}`}
              aria-current={i === index ? 'step' : undefined}
              className={cn(
                'size-1.5 rounded-full',
                i === index ? 'bg-foreground' : 'bg-muted-foreground/40'
              )}
              onClick={() => setIndex(i)}
            />
          ))}
        </div>
        <div className="flex gap-2">
          {last ? (
            <>
              <Button type="button" size="sm" variant="ghost" onClick={() => setIndex(index - 1)}>
                Back
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={() => void window.noopDesktop.fullDiskAccess.openSettings()}
              >
                Open System Settings
              </Button>
            </>
          ) : (
            <>
              <Button type="button" size="sm" variant="ghost" onClick={dismiss}>
                Dismiss
              </Button>
              <Button type="button" size="sm" onClick={() => setIndex(index + 1)}>
                Next
              </Button>
            </>
          )}
        </div>
      </div>
    </aside>
  )
}
