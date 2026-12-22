import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { LoaderCircle, Mic, Square } from 'lucide-react'
import { Button } from './ui/button'
import { cn } from '../lib/utils'
import { downmixToMono, inputLevel } from '../dictation-model'

export type DictationStatus = 'idle' | 'listening' | 'transcribing' | 'error'

export type UseDictationOptions = {
  /** Speech to text, supplied by the app: mono 16 kHz Float32 PCM in, text out. */
  transcribe: (audio: Float32Array, sampleRate: 16000) => Promise<string>
  /** Called with the trimmed text when it is not empty. */
  onText: (text: string) => void
}

export type UseDictationResult = {
  status: DictationStatus
  /** Live input level, 0..1, while listening. */
  level: number
  /** Short message while `status` is `'error'`. */
  error?: string
  start: () => void
  /** Stops recording and transcribes. */
  stop: () => void
  /** Stops recording (or drops a pending transcription) without calling `onText`. */
  cancel: () => void
}

type Session = {
  stream: MediaStream
  recorder: MediaRecorder
  chunks: Blob[]
  audio: AudioContext
  frame: number
}

export function useDictation({ transcribe, onText }: UseDictationOptions): UseDictationResult {
  const [status, setStatus] = useState<DictationStatus>('idle')
  const [level, setLevel] = useState(0)
  const [error, setError] = useState<string>()
  const transcribeRef = useRef(transcribe)
  transcribeRef.current = transcribe
  const onTextRef = useRef(onText)
  onTextRef.current = onText
  const sessionRef = useRef<Session | null>(null)
  // Bumped by cancel and unmount; a run that sees a newer value drops its result.
  const runRef = useRef(0)

  const release = useCallback(() => {
    const session = sessionRef.current
    sessionRef.current = null
    if (!session) return
    cancelAnimationFrame(session.frame)
    for (const track of session.stream.getTracks()) track.stop()
    void session.audio.close()
    setLevel(0)
  }, [])

  const cancel = useCallback(() => {
    runRef.current += 1
    const recorder = sessionRef.current?.recorder
    if (recorder && recorder.state !== 'inactive') recorder.stop()
    release()
    setStatus('idle')
    setError(undefined)
  }, [release])

  const start = useCallback(async () => {
    if (sessionRef.current) return
    const run = ++runRef.current
    setError(undefined)
    setStatus('listening')
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch (err) {
      if (run !== runRef.current) return
      const denied = err instanceof DOMException && (err.name === 'NotAllowedError' || err.name === 'SecurityError')
      setStatus('error')
      setError(denied ? 'Microphone access denied' : 'Microphone unavailable')
      return
    }
    if (run !== runRef.current) {
      for (const track of stream.getTracks()) track.stop()
      return
    }
    const recorder = new MediaRecorder(stream)
    const chunks: Blob[] = []
    recorder.ondataavailable = (event) => chunks.push(event.data)
    const audio = new AudioContext()
    const analyser = audio.createAnalyser()
    audio.createMediaStreamSource(stream).connect(analyser)
    const samples = new Float32Array(analyser.fftSize)
    const session: Session = { stream, recorder, chunks, audio, frame: 0 }
    const tick = () => {
      analyser.getFloatTimeDomainData(samples)
      setLevel(inputLevel(samples))
      session.frame = requestAnimationFrame(tick)
    }
    sessionRef.current = session
    recorder.start()
    tick()
  }, [])

  const stop = useCallback(async () => {
    const session = sessionRef.current
    // Still waiting for the microphone: nothing recorded yet.
    if (!session) return cancel()
    const run = runRef.current
    const stopped = new Promise((resolve) => session.recorder.addEventListener('stop', resolve, { once: true }))
    session.recorder.stop()
    release()
    setStatus('transcribing')
    try {
      await stopped
      const recording = new Blob(session.chunks, { type: session.recorder.mimeType })
      // decodeAudioData resamples to the context's rate.
      const decoded = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(await recording.arrayBuffer())
      const channels = Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i))
      const text = (await transcribeRef.current(downmixToMono(channels), 16000)).trim()
      if (run !== runRef.current) return
      setStatus('idle')
      if (text) onTextRef.current(text)
    } catch {
      if (run !== runRef.current) return
      setStatus('error')
      setError('Transcription failed')
    }
  }, [cancel, release])

  useEffect(
    () => () => {
      runRef.current += 1
      release()
    },
    [release]
  )

  return { status, level, error, start: () => void start(), stop: () => void stop(), cancel }
}

export type DictationButtonProps = UseDictationOptions & {
  disabled?: boolean
  className?: string
}

/** Mic toggle for the composer toolbar. Click to start and stop; Escape while listening cancels. */
export function DictationButton({ transcribe, onText, disabled, className }: DictationButtonProps) {
  const { status, level, error, start, stop, cancel } = useDictation({ transcribe, onText })
  const listening = status === 'listening'
  const transcribing = status === 'transcribing'

  useEffect(() => {
    if (!listening) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // Escape ends dictation only, not a panel or dialog around it.
      event.preventDefault()
      event.stopPropagation()
      cancel()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [cancel, listening])

  return (
    <span className={cn('ucu:inline-flex ucu:min-w-0 ucu:items-center ucu:gap-1.5', className)}>
      <span className="ucu:relative ucu:inline-flex ucu:shrink-0">
        {listening ? (
          // Halo that swells with the input level; static when the user prefers reduced motion.
          <span
            aria-hidden="true"
            style={{ '--dictation-level': level } as CSSProperties}
            className="ucu:pointer-events-none ucu:absolute ucu:inset-0 ucu:rounded-full ucu:bg-primary/20 ucu:ring-1 ucu:ring-primary/35 ucu:opacity-[calc(0.45+var(--dictation-level)*0.55)] ucu:scale-[calc(1+var(--dictation-level)*0.45)] ucu:transition-[scale,opacity] ucu:duration-100 ucu:motion-reduce:scale-110 ucu:motion-reduce:opacity-70 ucu:motion-reduce:transition-none"
          />
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={listening ? 'Stop dictation' : transcribing ? 'Transcribing' : 'Start dictation'}
          aria-pressed={listening}
          aria-busy={transcribing || undefined}
          // Not `disabled` while transcribing, so the spinner keeps full colour.
          aria-disabled={transcribing || undefined}
          disabled={disabled}
          // Keeps the composer's focus and caret, where the text goes.
          onMouseDown={(event) => event.preventDefault()}
          onClick={transcribing ? undefined : listening ? stop : start}
          className={cn(
            'ucu:relative ucu:text-muted-foreground ucu:hover:text-foreground',
            listening && 'ucu:rounded-full ucu:text-primary ucu:hover:bg-transparent ucu:hover:text-primary',
            transcribing && 'ucu:pointer-events-none ucu:text-primary',
            status === 'error' && 'ucu:text-destructive'
          )}
        >
          {listening ? (
            <Square className="ucu:size-3 ucu:fill-current" aria-hidden="true" />
          ) : transcribing ? (
            <LoaderCircle className="ucu:size-4 ucu:animate-spin" aria-hidden="true" />
          ) : (
            <Mic className="ucu:size-4" aria-hidden="true" />
          )}
        </Button>
      </span>
      {status === 'error' ? (
        <span role="alert" className="ucu:truncate ucu:text-(length:--chat-text-xs) ucu:text-destructive">
          {error}
        </span>
      ) : null}
    </span>
  )
}
