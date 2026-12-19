import {
  ArrowLeft,
  ArrowRight,
  Camera,
  Code2,
  Copy,
  Crosshair,
  Download,
  ExternalLink,
  Plus,
  RefreshCw,
  Search,
  Send,
  Square,
  X,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  DidNavigateEvent,
  PageTitleUpdatedEvent,
  WebviewTag,
} from 'electron'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import type {
  DesktopBrowserAnnotation,
  DesktopBrowserDownload,
  DesktopBrowserElementContext,
  DesktopBrowserViewport,
  DesktopWorkspaceStatus,
} from '../../shared/desktop-api'
import { ScreenshotMarkup } from './ScreenshotMarkup'
import { PaneDialog } from './PaneDialog'
import { ipcErrorMessage } from '@noop-build/unified-chat-ui'

const PROFILE_ID = 'default'

type BrowserTab = {
  id: string
  title: string
  url: string
  profileId: string
}

type BrowserProfile = { id: string; name: string }

export function BrowserPane({
  workspace,
  operation,
  error,
  onStart,
  onStop,
  onSendAgent,
}: {
  workspace: DesktopWorkspaceStatus | null
  operation: string | null
  error: string | null
  onStart: () => void
  onStop: () => void
  onSendAgent: (message: string) => Promise<boolean>
}) {
  const preview = workspace?.preview
  const [browsing, setBrowsing] = useState(false)
  if (!workspace || preview?.status !== 'running' || !preview.url) {
    if (browsing) {
      return (
        <RunningBrowser
          key="standalone"
          initialUrl="about:blank"
          workspaceRoot="standalone"
          stopping={false}
          onStop={() => setBrowsing(false)}
          onSendAgent={onSendAgent}
        />
      )
    }
    return (
      <section
        className="grid min-h-full place-items-center content-center p-8 text-center text-muted-foreground"
        data-testid="desktop-preview-empty"
      >
        <Crosshair size={22} aria-hidden="true" className="mb-3 text-faint" />
        <h2 className="text-[13px] font-semibold text-ink-secondary">
          {operation === 'starting-preview'
            ? 'Starting preview…'
            : preview?.status === 'failed'
              ? 'Browser could not start'
              : 'No browser page running'}
        </h2>
        <p className="mt-1.5 mb-3.5 text-[11px] leading-relaxed">
          {preview?.error ??
            error ??
            'Open a website or preview your project in the Noop Browser.'}
        </p>
        <Button type="button" className="mb-2" size="sm" onClick={() => setBrowsing(true)}>
          Open browser
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!workspace || operation !== null}
          onClick={onStart}
        >
          Start preview
        </Button>
      </section>
    )
  }
  return (
    <RunningBrowser
      initialUrl={preview.url}
      workspaceRoot={workspace.root}
      stopping={operation === 'stopping-preview'}
      onStop={onStop}
      onSendAgent={onSendAgent}
    />
  )
}

function RunningBrowser({
  initialUrl,
  workspaceRoot,
  stopping,
  onStop,
  onSendAgent,
}: {
  initialUrl: string
  workspaceRoot: string
  stopping: boolean
  onStop: () => void
  onSendAgent: (message: string) => Promise<boolean>
}) {
  const storageKey = `noop:desktop-browser:${workspaceRoot}`
  const restored = useMemo(() => restoreBrowserState(storageKey), [storageKey])
  const initialTab = useMemo<BrowserTab>(
    () =>
      restored?.tabs[0] ?? {
        id: crypto.randomUUID(),
        title: initialUrl === 'about:blank' ? 'New tab' : 'Preview',
        url: initialUrl,
        profileId: PROFILE_ID,
      },
    [initialUrl, restored]
  )
  const [tabs, setTabs] = useState<BrowserTab[]>(restored?.tabs ?? [initialTab])
  const [activeId, setActiveId] = useState(restored?.activeId ?? initialTab.id)
  const [closedTabs, setClosedTabs] = useState<BrowserTab[]>(
    restored?.closedTabs ?? []
  )
  const guestRefs = useRef(new Map<string, WebviewTag>())
  const [registeredIds, setRegisteredIds] = useState<Set<string>>(new Set())
  const [address, setAddress] = useState(initialUrl)
  const [addressHistory, setAddressHistory] = useState<string[]>(
    () =>
      restored?.addressHistory ??
      Array.from(new Set((restored?.tabs ?? [initialTab]).map((tab) => tab.url)))
  )
  const [selecting, setSelecting] = useState(false)
  const [pending, setPending] = useState<DesktopBrowserElementContext | null>(
    null
  )
  const [comment, setComment] = useState('')
  const [intent, setIntent] = useState<'change' | 'question'>('change')
  const [priority, setPriority] = useState<'important' | 'normal'>('important')
  const [annotationsByPage, setAnnotationsByPage] = useState<
    Record<string, DesktopBrowserAnnotation[]>
  >({})
  const [sending, setSending] = useState(false)
  const [browserError, setBrowserError] = useState<string | null>(null)
  const [findOpen, setFindOpen] = useState(false)
  const [findText, setFindText] = useState('')
  const [findResult, setFindResult] = useState({ matches: 0, activeMatch: 0 })
  const findGeneration = useRef(0)
  const [viewport, setViewport] = useState<DesktopBrowserViewport>({
    id: 'default',
    label: 'Default',
    width: null,
    height: null,
    mobile: false,
  })
  const [profiles, setProfiles] = useState<BrowserProfile[]>(
    restored?.profiles ?? [{ id: PROFILE_ID, name: 'Default' }]
  )
  const [zoom, setZoom] = useState(1)
  const [profileDialog, setProfileDialog] = useState(false)
  const [profileName, setProfileName] = useState('')
  const [cookieStatus, setCookieStatus] = useState<string | null>(null)
  const [downloads, setDownloads] = useState<DesktopBrowserDownload[]>([])
  const [grabActive, setGrabActive] = useState(false)
  const grabActiveRef = useRef(false)
  const [grabMenu, setGrabMenu] = useState<DesktopBrowserElementContext | null>(
    null
  )
  const [grabStatus, setGrabStatus] = useState<string | null>(null)
  const [annotationStatus, setAnnotationStatus] = useState<string | null>(null)
  const [markupScreenshot, setMarkupScreenshot] = useState<string | null>(null)
  const [markupStatus, setMarkupStatus] = useState<string | null>(null)
  const activeTab = tabs.find((tab) => tab.id === activeId) ?? tabs[0]!
  const annotations = annotationsByPage[activeTab.id] ?? []

  const setActiveAnnotations = (
    next:
      | DesktopBrowserAnnotation[]
      | ((current: DesktopBrowserAnnotation[]) => DesktopBrowserAnnotation[])
  ) => {
    setAnnotationsByPage((current) => {
      const active = current[activeTab.id] ?? []
      return {
        ...current,
        [activeTab.id]: typeof next === 'function' ? next(active) : next,
      }
    })
  }

  useEffect(() => {
    setAddress(activeTab.url)
    setPending(null)
    if (registeredIds.has(activeTab.id)) {
      void window.noopDesktop.browser.setActive(activeTab.id)
    }
  }, [activeTab.id, activeTab.url, registeredIds])

  useEffect(() => {
    localStorage.setItem(
      storageKey,
      JSON.stringify({ tabs, activeId, closedTabs, profiles, addressHistory })
    )
  }, [activeId, addressHistory, closedTabs, profiles, storageKey, tabs])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const command = event.metaKey || event.ctrlKey
      if (command && event.key.toLowerCase() === 'l') {
        event.preventDefault()
        document
          .querySelector<HTMLInputElement>('#desktop-browser-address')
          ?.select()
      } else if (command && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        setFindOpen(true)
      } else if (command && event.key.toLowerCase() === 'r') {
        event.preventDefault()
        history('reload')
      } else if (command && event.key.toLowerCase() === 't') {
        event.preventDefault()
        event.shiftKey ? reopenClosedTab() : newTab()
      } else if (command && event.key.toLowerCase() === 'w') {
        event.preventDefault()
        closeActiveTab()
      } else if (event.altKey && event.key === 'ArrowLeft') {
        event.preventDefault()
        history('back')
      } else if (event.altKey && event.key === 'ArrowRight') {
        event.preventDefault()
        history('forward')
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  })

  useEffect(
    () =>
      window.noopDesktop.browser.onDownload((download) => {
        setDownloads((current) => {
          const index = current.findIndex((item) => item.id === download.id)
          return index === -1
            ? [...current, download]
            : current.map((item) =>
                item.id === download.id ? download : item
              )
        })
      }),
    []
  )

  const selectElement = async () => {
    if (!registeredIds.has(activeTab.id) || selecting) return
    setSelecting(true)
    setBrowserError(null)
    try {
      setPending(await window.noopDesktop.browser.selectElement(activeTab.id))
    } catch (cause) {
      setBrowserError(publicError(cause))
    } finally {
      setSelecting(false)
    }
  }

  const saveAnnotation = async () => {
    if (!pending || !comment.trim() || annotations.length >= 20) return
    const annotation: DesktopBrowserAnnotation = {
      id: crypto.randomUUID(),
      number: annotations.length + 1,
      intent,
      priority,
      comment: comment.trim().slice(0, 2_000),
      element: pending,
    }
    try {
      await window.noopDesktop.browser.showAnnotationMarker({
        pageId: activeTab.id,
        annotation,
      })
      setActiveAnnotations((current) => [...current, annotation])
      setPending(null)
      setComment('')
      setIntent('change')
      setPriority('important')
    } catch (cause) {
      setBrowserError(publicError(cause))
    }
  }

  const sendAnnotations = async () => {
    if (annotations.length === 0 || sending) return
    setSending(true)
    setBrowserError(null)
    try {
      const sent = await onSendAgent(formatAnnotations(annotations))
      if (!sent) {
        setBrowserError('Agent did not accept the design feedback.')
        return
      }
      await window.noopDesktop.browser.clearAnnotationMarkers(activeTab.id)
      setActiveAnnotations([])
      setAnnotationStatus('Design notes handed to agent')
    } catch (cause) {
      setBrowserError(publicError(cause))
    } finally {
      setSending(false)
    }
  }

  const syncAnnotationMarkers = async (next: DesktopBrowserAnnotation[]) => {
    await window.noopDesktop.browser.clearAnnotationMarkers(activeTab.id)
    for (const annotation of next) {
      await window.noopDesktop.browser.showAnnotationMarker({
        pageId: activeTab.id,
        annotation,
      })
    }
  }

  const deleteAnnotation = async (id: string) => {
    const next = annotations
      .filter((annotation) => annotation.id !== id)
      .map((annotation, index) => ({ ...annotation, number: index + 1 }))
    try {
      await syncAnnotationMarkers(next)
      setActiveAnnotations(next)
    } catch (cause) {
      setBrowserError(publicError(cause))
    }
  }

  const clearAnnotations = async () => {
    try {
      await window.noopDesktop.browser.clearAnnotationMarkers(activeTab.id)
      setActiveAnnotations([])
    } catch (cause) {
      setBrowserError(publicError(cause))
    }
  }

  const copyAnnotations = async () => {
    try {
      await window.noopDesktop.browser.copyText(formatAnnotations(annotations))
      setAnnotationStatus('Annotations copied')
    } catch (cause) {
      setBrowserError(publicError(cause))
    }
  }

  const navigate = () => {
    const target = normalizeAddress(address)
    if (!target) {
      setBrowserError('Enter an http or https URL.')
      return
    }
    setAddress(target)
    void window.noopDesktop.browser
      .navigate(activeTab.id, target)
      .catch((cause) => setBrowserError(publicError(cause)))
  }

  const history = (action: 'back' | 'forward' | 'reload' | 'stop') => {
    void window.noopDesktop.browser
      .history(activeTab.id, action)
      .catch((cause) => setBrowserError(publicError(cause)))
  }

  const runFind = async (text: string, findNext = false) => {
    if (!registeredIds.has(activeTab.id)) return
    const generation = ++findGeneration.current
    try {
      const result = await window.noopDesktop.browser.find({
        pageId: activeTab.id,
        text,
        findNext,
      })
      if (generation === findGeneration.current) setFindResult(result)
    } catch (cause) {
      setBrowserError(publicError(cause))
    }
  }

  useEffect(() => {
    if (!findOpen) return
    const timeout = window.setTimeout(() => void runFind(findText), 120)
    return () => window.clearTimeout(timeout)
  }, [activeTab.id, findOpen, findText, registeredIds])

  const changeViewport = async (viewportId: DesktopBrowserViewport['id']) => {
    try {
      setViewport(
        await window.noopDesktop.browser.setViewport(activeTab.id, viewportId)
      )
    } catch (cause) {
      setBrowserError(publicError(cause))
    }
  }

  const changeZoom = async (next: number) => {
    try {
      setZoom(
        await window.noopDesktop.browser.setZoomFactor(activeTab.id, next)
      )
    } catch (cause) {
      setBrowserError(publicError(cause))
    }
  }

  const changeProfile = (profileId: string) => {
    setTabs((current) =>
      current.map((tab) =>
        tab.id === activeTab.id ? { ...tab, profileId } : tab
      )
    )
    setRegisteredIds((current) => {
      const next = new Set(current)
      next.delete(activeTab.id)
      return next
    })
    setActiveAnnotations([])
    setPending(null)
    setCookieStatus(null)
  }

  const createProfile = () => {
    const name = profileName.trim().slice(0, 80)
    if (!name) return
    const profile = { id: `profile-${crypto.randomUUID()}`, name }
    setProfiles((current) => [...current, profile])
    setProfileName('')
    setProfileDialog(false)
    changeProfile(profile.id)
  }

  const importCookies = async () => {
    try {
      const result = await window.noopDesktop.browser.importCookies(
        activeTab.id
      )
      setCookieStatus(
        result.cancelled
          ? 'Cookie import cancelled'
          : `${result.imported} ${result.imported === 1 ? 'cookie' : 'cookies'} imported${result.rejected ? ` · ${result.rejected} rejected` : ''}`
      )
    } catch (cause) {
      setBrowserError(publicError(cause))
    }
  }

  const downloadAction = async (
    download: DesktopBrowserDownload,
    action: 'cancel' | 'open' | 'reveal' | 'dismiss'
  ) => {
    try {
      await window.noopDesktop.browser.downloadAction(download.id, action)
      if (action === 'dismiss') {
        setDownloads((current) =>
          current.filter((item) => item.id !== download.id)
        )
      }
    } catch (cause) {
      setBrowserError(publicError(cause))
    }
  }

  const stopGrab = async () => {
    grabActiveRef.current = false
    setGrabActive(false)
    await window.noopDesktop.browser
      .cancelPicker(activeTab.id)
      .catch(() => undefined)
  }

  const runGrabLoop = async () => {
    try {
      while (grabActiveRef.current) {
        const result = await window.noopDesktop.browser.grabElement(
          activeTab.id
        )
        if (!result) break
        if (result.action === 'menu') {
          grabActiveRef.current = false
          setGrabActive(false)
          setGrabMenu(result.element)
          return
        }
        await window.noopDesktop.browser.copyElement({
          pageId: activeTab.id,
          element: result.element,
          kind: result.action === 'screenshot' ? 'screenshot' : 'content',
        })
        setGrabStatus(
          result.action === 'screenshot'
            ? 'Element screenshot copied'
            : 'Element context copied'
        )
      }
    } catch (cause) {
      setBrowserError(publicError(cause))
    } finally {
      if (grabActiveRef.current) return
      setGrabActive(false)
    }
  }

  const toggleGrab = () => {
    if (grabActiveRef.current) {
      void stopGrab()
      return
    }
    grabActiveRef.current = true
    setGrabActive(true)
    setGrabStatus(null)
    void runGrabLoop()
  }

  const copyGrabMenu = async (kind: 'content' | 'screenshot') => {
    if (!grabMenu) return
    try {
      await window.noopDesktop.browser.copyElement({
        pageId: activeTab.id,
        element: grabMenu,
        kind,
      })
      setGrabStatus(
        kind === 'screenshot'
          ? 'Element screenshot copied'
          : 'Element context copied'
      )
      setGrabMenu(null)
      grabActiveRef.current = true
      setGrabActive(true)
      void runGrabLoop()
    } catch (cause) {
      setBrowserError(publicError(cause))
    }
  }

  const openMarkup = async () => {
    try {
      setMarkupStatus(null)
      setMarkupScreenshot(
        await window.noopDesktop.browser.capturePage(activeTab.id)
      )
    } catch (cause) {
      setBrowserError(publicError(cause))
    }
  }

  const newTab = () => {
    const tab: BrowserTab = {
      id: crypto.randomUUID(),
      title: 'New tab',
      url: 'about:blank',
      profileId: PROFILE_ID,
    }
    setTabs((current) => [...current, tab])
    setActiveId(tab.id)
  }

  const closeActiveTab = () => {
    setTabs((current) => {
      const closing = current.find((tab) => tab.id === activeId)
      if (!closing) return current
      setClosedTabs((closed) => [...closed.slice(-9), closing])
      const remaining = current.filter((tab) => tab.id !== activeId)
      if (remaining.length > 0) {
        setActiveId(remaining.at(-1)!.id)
        return remaining
      }
      const replacement: BrowserTab = {
        id: crypto.randomUUID(),
        title: 'New tab',
        url: 'about:blank',
        profileId: PROFILE_ID,
      }
      setActiveId(replacement.id)
      return [replacement]
    })
  }

  const reopenClosedTab = () => {
    const tab = closedTabs.at(-1)
    if (!tab) return
    setClosedTabs((current) => current.slice(0, -1))
    setTabs((current) => [...current, tab])
    setActiveId(tab.id)
  }

  return (
    <section
      className="flex h-full min-h-full flex-col overflow-hidden"
      data-testid="desktop-browser-running"
    >
      <div
        className="flex flex-wrap items-center gap-1 border-b border-border-subtle bg-muted px-1.5 pt-1.5 pb-1"
        role="tablist"
        aria-label="Browser tabs"
      >
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {tabs.map((tab) => {
            const active = tab.id === activeTab.id
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveId(tab.id)}
                className={cn(
                  'flex h-7 max-w-36 min-w-20 cursor-pointer items-center justify-between gap-2 rounded-md border px-2.5 text-[11px] transition-colors',
                  active
                    ? 'border-border bg-card font-medium text-foreground shadow-2xs'
                    : 'border-transparent bg-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground'
                )}
              >
                <span className="truncate">{tab.title}</span>
              </button>
            )
          })}
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="New browser tab"
            onClick={newTab}
          >
            <Plus size={13} aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Reopen closed tab"
            disabled={closedTabs.length === 0}
            onClick={reopenClosedTab}
          >
            <RefreshCw size={12} aria-hidden="true" />
          </Button>
        </div>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant={grabActive ? 'default' : 'outline'}
            size="xs"
            aria-label={grabActive ? 'Stop Grab' : 'Grab element'}
            aria-pressed={grabActive}
            disabled={!registeredIds.has(activeTab.id) || selecting}
            onClick={toggleGrab}
          >
            <Copy size={12} aria-hidden="true" />
            {grabActive ? 'Stop' : 'Grab'}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            aria-label="Draw on screenshot"
            disabled={
              !registeredIds.has(activeTab.id) || selecting || grabActive
            }
            onClick={() => void openMarkup()}
          >
            <Camera size={12} aria-hidden="true" />
            Draw
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1 border-b border-border-subtle bg-sidebar p-1.5">
        <div className="flex w-full items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Back"
            onClick={() => history('back')}
          >
            <ArrowLeft size={13} aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Forward"
            onClick={() => history('forward')}
          >
            <ArrowRight size={13} aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Reload"
            onClick={() => history('reload')}
          >
            <RefreshCw size={13} aria-hidden="true" />
          </Button>
          <form
            className="min-w-0 flex-1"
            onSubmit={(event) => {
              event.preventDefault()
              navigate()
            }}
          >
            <Label className="sr-only" htmlFor="desktop-browser-address">
              Address
            </Label>
            <Input
              id="desktop-browser-address"
              list="desktop-browser-address-history"
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              className="h-7 px-2 font-mono text-[11px]"
            />
            <datalist id="desktop-browser-address-history">
              {addressHistory.map((url) => (
                <option key={url} value={url} />
              ))}
            </datalist>
          </form>
          <Button
            type="button"
            variant={findOpen ? 'secondary' : 'ghost'}
            size="icon-xs"
            aria-label="Find in page"
            aria-pressed={findOpen}
            onClick={() => setFindOpen((current) => !current)}
          >
            <Search size={13} aria-hidden="true" />
          </Button>
        </div>

        <div className="flex w-full flex-wrap items-center gap-1">
          <Select
            value={viewport.id}
            onValueChange={(val) =>
              void changeViewport(val as DesktopBrowserViewport['id'])
            }
          >
            <SelectTrigger
              id="desktop-browser-viewport"
              aria-label="Viewport"
              size="xs"
              className="w-[82px]"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="default">Default</SelectItem>
              <SelectItem value="mobile">Mobile</SelectItem>
              <SelectItem value="tablet">Tablet</SelectItem>
              <SelectItem value="laptop">Laptop</SelectItem>
              <SelectItem value="desktop">Desktop</SelectItem>
            </SelectContent>
          </Select>

          <Select value={activeTab.profileId} onValueChange={changeProfile}>
            <SelectTrigger
              id="desktop-browser-profile"
              aria-label="Profile"
              size="xs"
              className="w-[84px]"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {profiles.map((profile) => (
                <SelectItem key={profile.id} value={profile.id}>
                  {profile.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Create browser profile"
            onClick={() => setProfileDialog(true)}
          >
            <Plus size={13} aria-hidden="true" />
          </Button>

          <div className="inline-flex items-center rounded-sm border border-border-subtle bg-field px-0.5">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="size-5"
              aria-label="Zoom out"
              onClick={() => void changeZoom(zoom - 0.1)}
            >
              −
            </Button>
            <span
              className="min-w-8 text-center text-[10px] text-muted-foreground tabular-nums"
              aria-label="Zoom level"
            >
              {Math.round(zoom * 100)}%
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="size-5"
              aria-label="Zoom in"
              onClick={() => void changeZoom(zoom + 0.1)}
            >
              +
            </Button>
          </div>

          <div className="ml-auto flex items-center gap-0.5">
            <Button
              type="button"
              variant={selecting ? 'default' : 'outline'}
              size="xs"
              aria-label="Annotate element"
              aria-pressed={selecting}
              disabled={
                !registeredIds.has(activeTab.id) || selecting || grabActive
              }
              onClick={() => void selectElement()}
            >
              <Crosshair size={12} aria-hidden="true" />
              {selecting ? 'Selecting…' : 'Annotate'}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Import cookies"
              disabled={!registeredIds.has(activeTab.id)}
              onClick={() => void importCookies()}
            >
              <Download size={13} aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Open DevTools"
              onClick={() =>
                void window.noopDesktop.browser
                  .openDevTools(activeTab.id)
                  .catch((cause) => setBrowserError(publicError(cause)))
              }
            >
              <Code2 size={13} aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Open in system browser"
              onClick={() =>
                void window.noopDesktop.browser
                  .openExternal(activeTab.id)
                  .catch((cause) => setBrowserError(publicError(cause)))
              }
            >
              <ExternalLink size={13} aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={initialUrl === 'about:blank' ? 'Stop browsing' : 'Stop preview'}
              disabled={stopping}
              onClick={onStop}
            >
              <Square size={12} aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Close browser tab"
              onClick={closeActiveTab}
            >
              <X size={13} aria-hidden="true" />
            </Button>
          </div>
        </div>
      </div>

      {findOpen ? (
        <div className="flex items-center gap-2 border-b border-border-subtle bg-muted px-2 py-1.5">
          <Label className="sr-only" htmlFor="desktop-browser-find">
            Find text
          </Label>
          <Input
            id="desktop-browser-find"
            aria-label="Find text"
            autoFocus
            placeholder="Find in page…"
            value={findText}
            onChange={(event) => setFindText(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === 'Enter' &&
                !event.nativeEvent.isComposing &&
                event.keyCode !== 229
              )
                void runFind(findText, true)
              if (event.key === 'Escape') setFindOpen(false)
            }}
            className="h-7 flex-1 text-xs"
          />
          <span
            className="text-[11px] whitespace-nowrap text-muted-foreground tabular-nums"
            role="status"
            aria-label="Find result"
          >
            {findResult.matches} {findResult.matches === 1 ? 'match' : 'matches'}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Close find"
            onClick={() => {
              setFindOpen(false)
              setFindText('')
              void runFind('')
            }}
          >
            <X size={12} aria-hidden="true" />
          </Button>
        </div>
      ) : null}

      <span className="sr-only" role="status" aria-label="Viewport size">
        {viewport.width && viewport.height
          ? `${viewport.label} · ${viewport.width} × ${viewport.height}`
          : 'Default'}
      </span>

      {cookieStatus ? (
        <StatusStrip label="Cookie import status">{cookieStatus}</StatusStrip>
      ) : null}
      {grabStatus ? (
        <StatusStrip label="Grab status">{grabStatus}</StatusStrip>
      ) : null}
      {annotationStatus ? (
        <StatusStrip label="Annotation status">{annotationStatus}</StatusStrip>
      ) : null}
      {markupStatus ? (
        <StatusStrip label="Markup status">{markupStatus}</StatusStrip>
      ) : null}
      {selecting ? (
        <StatusStrip>Select an element on the page</StatusStrip>
      ) : null}

      {browserError ? (
        <Alert variant="destructive" className="rounded-none border-x-0 border-t-0">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>{browserError}</span>
            {browserError.includes('ERR_CERT_') ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() =>
                  void window.noopDesktop.browser
                    .allowLocalCertificate(activeTab.id, address)
                    .then(() => {
                      setBrowserError(null)
                      navigate()
                    })
                    .catch((cause) => setBrowserError(publicError(cause)))
                }
              >
                Trust local certificate
              </Button>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="relative min-h-0 flex-1 bg-[var(--white-surface)]">
        {tabs.map((tab) => (
          <BrowserGuest
            key={`${tab.id}:${tab.profileId}`}
            tab={tab}
            active={tab.id === activeTab.id}
            onGuest={(pageId, guest) => {
              if (guest) {
                guestRefs.current.set(pageId, guest)
              } else {
                guestRefs.current.delete(pageId)
                setRegisteredIds((current) => {
                  if (!current.has(pageId)) return current
                  const next = new Set(current)
                  next.delete(pageId)
                  return next
                })
              }
            }}
            onReady={(pageId) => {
              setRegisteredIds((current) => new Set(current).add(pageId))
              if (pageId === activeId) {
                void window.noopDesktop.browser.setActive(pageId)
              }
            }}
            onNavigate={(pageId, url) => {
              setAddressHistory((current) =>
                [url, ...current.filter((item) => item !== url)].slice(0, 100)
              )
              setTabs((current) =>
                current.map((item) =>
                  item.id === pageId ? { ...item, url } : item
                )
              )
              setAnnotationsByPage((current) => ({
                ...current,
                [pageId]: [],
              }))
              if (pageId === activeId) {
                setAddress(url)
                setPending(null)
                setAnnotationStatus(null)
              }
            }}
            onTitle={(pageId, title) =>
              setTabs((current) =>
                current.map((item) =>
                  item.id === pageId
                    ? { ...item, title: title.trim() || item.title }
                    : item
                )
              )
            }
            onError={setBrowserError}
          />
        ))}

        {pending ? (
          <PaneDialog
            label="Add annotation"
            onClose={() => setPending(null)}
            className="absolute inset-x-3 top-3 z-10"
          >
            <Card className="gap-2.5 bg-inset/95 p-3 shadow-xl backdrop-blur">
              <div className="grid gap-0.5">
                <strong className="text-xs font-semibold text-foreground">
                  Add annotation
                </strong>
                <span className="truncate text-[11px] text-muted-foreground">
                  {pending.tag}
                  {pending.accessibleName ? ` · ${pending.accessibleName}` : ''}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="grid gap-1">
                  <Label htmlFor="desktop-annotation-intent">Intent</Label>
                  <Select
                    value={intent}
                    onValueChange={(val) =>
                      setIntent(val as 'change' | 'question')
                    }
                  >
                    <SelectTrigger
                      id="desktop-annotation-intent"
                      aria-label="Intent"
                      size="sm"
                      className="w-full"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="change">Change</SelectItem>
                      <SelectItem value="question">Question</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-1">
                  <Label htmlFor="desktop-annotation-priority">Priority</Label>
                  <Select
                    value={priority}
                    onValueChange={(val) =>
                      setPriority(val as 'important' | 'normal')
                    }
                  >
                    <SelectTrigger
                      id="desktop-annotation-priority"
                      aria-label="Annotation priority"
                      size="sm"
                      className="w-full"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="important">Important</SelectItem>
                      <SelectItem value="normal">Normal</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="grid gap-1">
                <Label htmlFor="desktop-annotation-comment">
                  Annotation comment
                </Label>
                <Textarea
                  id="desktop-annotation-comment"
                  aria-label="Annotation comment"
                  maxLength={2_000}
                  rows={3}
                  placeholder="Describe the UI change or question…"
                  value={comment}
                  onChange={(event) => setComment(event.target.value)}
                  className="min-h-20"
                />
              </div>
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setPending(null)}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={!comment.trim()}
                  onClick={() => void saveAnnotation()}
                >
                  Save annotation
                </Button>
              </div>
            </Card>
          </PaneDialog>
        ) : null}

        {profileDialog ? (
          <PaneDialog
            label="Create browser profile"
            onClose={() => setProfileDialog(false)}
            className="absolute inset-x-3 top-3 z-10"
          >
            <Card className="gap-2.5 bg-inset/95 p-3 shadow-xl backdrop-blur">
              <strong className="text-xs font-semibold text-foreground">
                Create browser profile
              </strong>
              <div className="grid gap-1.5">
                <Label htmlFor="desktop-profile-name">Profile name</Label>
                <Input
                  id="desktop-profile-name"
                  aria-label="Profile name"
                  autoFocus
                  maxLength={80}
                  value={profileName}
                  onChange={(event) => setProfileName(event.target.value)}
                />
              </div>
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setProfileDialog(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={!profileName.trim()}
                  onClick={createProfile}
                >
                  Create profile
                </Button>
              </div>
            </Card>
          </PaneDialog>
        ) : null}

        {grabMenu ? (
          <PaneDialog
            label="Grab element actions"
            onClose={() => setGrabMenu(null)}
            className="absolute inset-x-3 top-3 z-10"
          >
            <Card className="gap-2.5 bg-inset/95 p-3 shadow-xl backdrop-blur">
              <div className="grid gap-0.5">
                <strong className="text-xs font-semibold text-foreground">
                  Grab element
                </strong>
                <span className="truncate text-[11px] text-muted-foreground">
                  {grabMenu.tag}
                  {grabMenu.accessibleName ? ` · ${grabMenu.accessibleName}` : ''}
                </span>
              </div>
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void copyGrabMenu('content')}
                >
                  <Copy size={13} aria-hidden="true" />
                  Copy contents
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void copyGrabMenu('screenshot')}
                >
                  <Camera size={13} aria-hidden="true" />
                  Copy screenshot
                </Button>
              </div>
            </Card>
          </PaneDialog>
        ) : null}

        {markupScreenshot ? (
          <ScreenshotMarkup
            screenshot={markupScreenshot}
            onClose={() => setMarkupScreenshot(null)}
            onCopy={async (dataUrl) => {
              await window.noopDesktop.browser.copyImage(dataUrl)
              setMarkupStatus('Marked screenshot copied')
              setMarkupScreenshot(null)
            }}
          />
        ) : null}
      </div>

      {downloads.length > 0 ? (
        <aside
          className="max-h-32 divide-y divide-border-subtle overflow-y-auto border-t bg-muted px-2.5 py-1.5"
          role="region"
          aria-label="Downloads"
        >
          {downloads.map((download) => (
            <div
              className="flex items-center gap-1.5 py-1.5"
              key={download.id}
            >
              <div className="mr-auto grid min-w-0">
                <strong className="truncate text-[11px] font-medium text-foreground">
                  {download.fileName}
                </strong>
                <span className="truncate text-[10px] text-muted-foreground">
                  {downloadLabel(download)}
                </span>
              </div>
              {download.state === 'progressing' ? (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => void downloadAction(download, 'cancel')}
                >
                  Cancel
                </Button>
              ) : (
                <>
                  {download.state === 'completed' ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => void downloadAction(download, 'open')}
                    >
                      Open
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => void downloadAction(download, 'reveal')}
                  >
                    Reveal
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Dismiss ${download.fileName}`}
                    onClick={() => void downloadAction(download, 'dismiss')}
                  >
                    <X size={12} aria-hidden="true" />
                  </Button>
                </>
              )}
            </div>
          ))}
        </aside>
      ) : null}

      {annotations.length > 0 ? (
        <aside
          className="max-h-48 overflow-y-auto border-t bg-muted p-2.5"
          data-testid="desktop-browser-annotations"
          aria-label="Page annotations"
        >
          <div className="mb-2 flex flex-wrap items-center justify-between gap-1.5 text-xs">
            <strong className="font-semibold text-foreground">
              Annotations ({annotations.length})
            </strong>
            <div className="flex flex-wrap items-center gap-1">
              <Select value="current" onValueChange={() => undefined}>
                <SelectTrigger
                  id="desktop-browser-agent-target"
                  aria-label="Agent target"
                  size="xs"
                  className="w-[114px]"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="current">Current agent</SelectItem>
                </SelectContent>
              </Select>
              <Button
                type="button"
                variant="outline"
                size="icon-xs"
                aria-label="Copy annotations"
                onClick={() => void copyAnnotations()}
              >
                <Copy size={12} aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                aria-label="Clear annotations"
                onClick={() => void clearAnnotations()}
              >
                Clear
              </Button>
              <Button
                type="button"
                size="xs"
                disabled={sending}
                aria-label="Send annotations to agent"
                onClick={() => void sendAnnotations()}
              >
                <Send size={12} aria-hidden="true" />
                Send to agent
              </Button>
            </div>
          </div>
          <div className="divide-y divide-border-subtle">
            {annotations.map((annotation) => (
              <div
                className="grid grid-cols-[20px_minmax(0,1fr)_24px] items-start gap-2 py-2"
                key={annotation.id}
              >
                <Badge className="size-5 justify-center rounded-full p-0 text-[10px] font-bold">
                  {annotation.number}
                </Badge>
                <div className="min-w-0">
                  <strong className="text-[11px] font-medium text-ink-secondary">
                    {annotation.intent === 'change' ? 'Change' : 'Question'}
                  </strong>
                  <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
                    {annotation.comment}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Delete annotation ${annotation.number}`}
                  onClick={() => void deleteAnnotation(annotation.id)}
                >
                  <X size={12} aria-hidden="true" />
                </Button>
              </div>
            ))}
          </div>
        </aside>
      ) : null}
    </section>
  )
}

function StatusStrip({
  label,
  children,
}: {
  label?: string
  children: React.ReactNode
}) {
  return (
    <div
      className="border-b border-coral-border bg-coral-soft px-2.5 py-1 text-[11px] text-foreground"
      role="status"
      aria-label={label}
    >
      {children}
    </div>
  )
}

function BrowserGuest({
  tab,
  active,
  onGuest,
  onReady,
  onNavigate,
  onTitle,
  onError,
}: {
  tab: BrowserTab
  active: boolean
  onGuest: (pageId: string, guest: WebviewTag | null) => void
  onReady: (pageId: string) => void
  onNavigate: (pageId: string, url: string) => void
  onTitle: (pageId: string, title: string) => void
  onError: (message: string) => void
}) {
  const ref = useRef<WebviewTag | null>(null)
  const initialUrl = useRef(tab.url)
  useEffect(() => {
    const guest = ref.current
    if (!guest) return
    onGuest(tab.id, guest)
    const ready = () => {
      void window.noopDesktop.browser
        .register({
          pageId: tab.id,
          webContentsId: guest.getWebContentsId(),
          profileId: tab.profileId,
        })
        .then(() => onReady(tab.id))
        .catch((cause) => onError(publicError(cause)))
    }
    const navigate = (event: DidNavigateEvent) => onNavigate(tab.id, event.url)
    const title = (event: PageTitleUpdatedEvent) =>
      onTitle(tab.id, event.title)
    const failed = (event: Event) => {
      const detail = event as Event & {
        errorCode: number
        errorDescription: string
        validatedURL: string
      }
      if (detail.errorCode !== -3) {
        onError(
          `Could not load ${detail.validatedURL}: ${detail.errorDescription}`
        )
      }
    }
    guest.addEventListener('dom-ready', ready)
    guest.addEventListener('did-navigate', navigate)
    guest.addEventListener('page-title-updated', title)
    guest.addEventListener('did-fail-load', failed)
    return () => {
      guest.removeEventListener('dom-ready', ready)
      guest.removeEventListener('did-navigate', navigate)
      guest.removeEventListener('page-title-updated', title)
      guest.removeEventListener('did-fail-load', failed)
      onGuest(tab.id, null)
      void window.noopDesktop.browser.unregister(tab.id).catch(() => undefined)
    }
  }, [tab.id, tab.profileId])
  return (
    <webview
      ref={ref}
      className={cn(
        'absolute inset-0 size-full min-w-0 border-0 bg-[var(--white-surface)]',
        active ? 'flex' : 'hidden'
      )}
      data-active={active}
      title="Workspace browser"
      src={initialUrl.current}
      partition={`persist:noop-browser-${tab.profileId}`}
    />
  )
}

function restoreBrowserState(storageKey: string): {
  tabs: BrowserTab[]
  activeId: string
  closedTabs: BrowserTab[]
  profiles: BrowserProfile[]
  addressHistory: string[]
} | null {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(storageKey) ?? 'null'
    )
    if (!value || typeof value !== 'object') return null
    const state = value as Record<string, unknown>
    if (!Array.isArray(state.tabs) || state.tabs.length === 0) return null
    const tabs = state.tabs.filter(isBrowserTab).slice(0, 30)
    if (tabs.length === 0) return null
    const profiles = Array.isArray(state.profiles)
      ? state.profiles.filter(isBrowserProfile).slice(0, 20)
      : []
    if (!profiles.some((profile) => profile.id === PROFILE_ID)) {
      profiles.unshift({ id: PROFILE_ID, name: 'Default' })
    }
    const activeId =
      typeof state.activeId === 'string' &&
      tabs.some((tab) => tab.id === state.activeId)
        ? state.activeId
        : tabs[0]!.id
    return {
      tabs,
      activeId,
      profiles,
      addressHistory: Array.isArray(state.addressHistory)
        ? state.addressHistory
            .filter(
              (url): url is string =>
                typeof url === 'string' &&
                (url === 'about:blank' || normalizeAddress(url) !== null)
            )
            .slice(0, 100)
        : tabs.map((tab) => tab.url),
      closedTabs: Array.isArray(state.closedTabs)
        ? state.closedTabs.filter(isBrowserTab).slice(-10)
        : [],
    }
  } catch {
    return null
  }
}

function isBrowserTab(value: unknown): value is BrowserTab {
  if (!value || typeof value !== 'object') return false
  const tab = value as Record<string, unknown>
  return (
    typeof tab.id === 'string' &&
    typeof tab.title === 'string' &&
    typeof tab.url === 'string' &&
    (tab.url === 'about:blank' || normalizeAddress(tab.url) !== null) &&
    typeof tab.profileId === 'string'
  )
}

function isBrowserProfile(value: unknown): value is BrowserProfile {
  if (!value || typeof value !== 'object') return false
  const profile = value as Record<string, unknown>
  return typeof profile.id === 'string' && typeof profile.name === 'string'
}

function formatAnnotations(annotations: DesktopBrowserAnnotation[]) {
  const page = annotations[0]?.element.pageUrl ?? 'about:blank'
  return [
    '## Desktop Design Feedback',
    '',
    `Page: ${page}`,
    '',
    ...annotations.flatMap((annotation) => [
      `${annotation.number}. [${capitalize(annotation.intent)}] [${capitalize(annotation.priority)}] ${annotation.comment}`,
      `   Element: <${annotation.element.tag}>${annotation.element.accessibleName ? ` “${annotation.element.accessibleName}”` : ''}`,
      `   Selector: ${annotation.element.selector}`,
      ...(annotation.element.source
        ? [`   Source: ${annotation.element.source}`]
        : []),
    ]),
  ].join('\n')
}

function normalizeAddress(value: string) {
  const candidate = /^https?:\/\//i.test(value.trim())
    ? value.trim()
    : `https://${value.trim()}`
  try {
    const url = new URL(candidate)
    return url.protocol === 'http:' || url.protocol === 'https:'
      ? url.toString()
      : null
  } catch {
    return null
  }
}

function capitalize(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1)
}

function downloadLabel(download: DesktopBrowserDownload) {
  if (download.state === 'completed') return 'Complete'
  if (download.state === 'cancelled') return 'Cancelled'
  if (download.state === 'interrupted') return 'Interrupted'
  if (download.totalBytes <= 0) return 'Downloading…'
  return `${Math.round((download.receivedBytes / download.totalBytes) * 100)}%`
}

function publicError(cause: unknown) {
  return ipcErrorMessage(cause, 'Desktop browser operation failed.').slice(0, 500)
}
