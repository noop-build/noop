import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Slider } from '@/components/ui/slider'
import { Toggle } from '@/components/ui/toggle'
import { PaneDialog } from './PaneDialog'

type Tool =
  | 'pen'
  | 'highlighter'
  | 'arrow'
  | 'rectangle'
  | 'ellipse'
  | 'text'

type Point = { x: number; y: number }

type Mark = {
  tool: Tool
  color: string
  width: number
  fontSize: number
  text: string
  points: Point[]
}

const TOOLS: Array<{ id: Tool; label: string }> = [
  { id: 'pen', label: 'Pen' },
  { id: 'highlighter', label: 'Highlighter' },
  { id: 'arrow', label: 'Arrow' },
  { id: 'rectangle', label: 'Rectangle' },
  { id: 'ellipse', label: 'Ellipse' },
  { id: 'text', label: 'Text' },
]

export function ScreenshotMarkup({
  screenshot,
  onCopy,
  onClose,
}: {
  screenshot: string
  onCopy: (dataUrl: string) => Promise<void>
  onClose: () => void
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const imageRef = useRef<HTMLImageElement | null>(null)
  const [tool, setTool] = useState<Tool>('pen')
  const [color, setColor] = useState('#ff5a49')
  const [width, setWidth] = useState(4)
  const [fontSize, setFontSize] = useState(24)
  const [text, setText] = useState('')
  const [marks, setMarks] = useState<Mark[]>([])
  const [redo, setRedo] = useState<Mark[]>([])
  const [active, setActive] = useState<Mark | null>(null)
  const [copying, setCopying] = useState(false)

  useEffect(() => {
    const image = new Image()
    image.onload = () => {
      imageRef.current = image
      const canvas = canvasRef.current
      if (!canvas) return
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      draw(canvas, image, marks, active)
    }
    image.src = screenshot
  }, [screenshot])

  useEffect(() => {
    const canvas = canvasRef.current
    const image = imageRef.current
    if (canvas && image) draw(canvas, image, marks, active)
  }, [active, marks])

  const pointFor = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = event.currentTarget
    const bounds = canvas.getBoundingClientRect()
    return {
      x: ((event.clientX - bounds.left) / bounds.width) * canvas.width,
      y: ((event.clientY - bounds.top) / bounds.height) * canvas.height,
    }
  }

  const begin = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const point = pointFor(event)
    if (tool === 'text') {
      if (!text.trim()) return
      setMarks((current) => [
        ...current,
        { tool, color, width, fontSize, text: text.trim(), points: [point] },
      ])
      setText('')
      setRedo([])
      return
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    setActive({
      tool,
      color,
      width,
      fontSize,
      text: '',
      points: [point, point],
    })
  }

  const move = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!active) return
    const point = pointFor(event)
    setActive((current) => {
      if (!current) return null
      return current.tool === 'pen' || current.tool === 'highlighter'
        ? { ...current, points: [...current.points, point] }
        : { ...current, points: [current.points[0]!, point] }
    })
  }

  const finish = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!active) return
    event.currentTarget.releasePointerCapture(event.pointerId)
    setMarks((current) => [...current, active])
    setRedo([])
    setActive(null)
  }

  const copy = async () => {
    const canvas = canvasRef.current
    const image = imageRef.current
    if (!canvas || !image || copying) return
    setCopying(true)
    try {
      draw(canvas, image, marks, null)
      await onCopy(canvas.toDataURL('image/png'))
    } finally {
      setCopying(false)
    }
  }

  return (
    <PaneDialog
      label="Draw on screenshot"
      onClose={onClose}
      className="absolute inset-0 z-20"
    >
      <div className="grid h-full grid-rows-[auto_minmax(0,1fr)_auto] bg-field/98 text-foreground">
        <div
          className="flex flex-wrap items-center gap-1.5 border-b bg-muted p-2"
          role="toolbar"
          aria-label="Markup tools"
        >
          {TOOLS.map((item) => (
            <Toggle
              key={item.id}
              variant="outline"
              size="xs"
              pressed={tool === item.id}
              onPressedChange={() => setTool(item.id)}
            >
              {item.label}
            </Toggle>
          ))}
          <Label className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
            <span className="sr-only">Markup color</span>
            <input
              type="color"
              aria-label="Markup color"
              value={color}
              onChange={(event) => setColor(event.target.value)}
              className="h-6 w-7 cursor-pointer rounded border border-input bg-transparent p-0.5"
            />
          </Label>
          <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <span>Width</span>
            <Slider
              aria-label="Stroke width"
              min={1}
              max={24}
              step={1}
              value={[width]}
              onValueChange={([val]) => {
                if (val !== undefined) setWidth(val)
              }}
              className="w-16"
            />
          </div>
          <div className="flex items-center gap-1 text-[11px] text-muted-foreground">
            <span>Font</span>
            <Input
              type="number"
              aria-label="Font size"
              min={10}
              max={96}
              value={fontSize}
              onChange={(event) => setFontSize(Number(event.target.value))}
              className="h-6 w-14 px-1.5 text-[11px]"
            />
          </div>
          <Input
            aria-label="Text annotation"
            placeholder="Text annotation"
            value={text}
            onChange={(event) => setText(event.target.value)}
            className="h-7 min-w-28 flex-1 text-xs"
          />
        </div>

        <div className="grid min-h-0 place-items-center overflow-auto bg-[var(--bg-canvas-dark)] p-2">
          <canvas
            ref={canvasRef}
            aria-label="Screenshot canvas"
            className="block max-h-full max-w-full cursor-crosshair touch-none bg-[var(--white-surface)]"
            onPointerDown={begin}
            onPointerMove={move}
            onPointerUp={finish}
            onPointerCancel={() => setActive(null)}
          />
        </div>

        <div className="flex flex-wrap items-center justify-end gap-1.5 border-t bg-muted p-2">
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={marks.length === 0}
            onClick={() => {
              const mark = marks.at(-1)
              if (!mark) return
              setMarks((current) => current.slice(0, -1))
              setRedo((current) => [...current, mark])
            }}
          >
            Undo
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={redo.length === 0}
            onClick={() => {
              const mark = redo.at(-1)
              if (!mark) return
              setRedo((current) => current.slice(0, -1))
              setMarks((current) => [...current, mark])
            }}
          >
            Redo
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={marks.length === 0}
            onClick={() => {
              setRedo([...marks])
              setMarks([])
            }}
          >
            Clear
          </Button>
          <Button type="button" variant="ghost" size="xs" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            size="xs"
            disabled={copying}
            onClick={() => void copy()}
          >
            Copy image
          </Button>
        </div>
      </div>
    </PaneDialog>
  )
}

function draw(
  canvas: HTMLCanvasElement,
  image: HTMLImageElement,
  marks: Mark[],
  active: Mark | null
) {
  const context = canvas.getContext('2d')
  if (!context) return
  context.clearRect(0, 0, canvas.width, canvas.height)
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  for (const mark of active ? [...marks, active] : marks) drawMark(context, mark)
}

function drawMark(context: CanvasRenderingContext2D, mark: Mark) {
  const start = mark.points[0]
  const end = mark.points.at(-1)
  if (!start || !end) return
  context.save()
  context.strokeStyle = mark.color
  context.fillStyle = mark.color
  context.lineWidth = mark.width
  context.lineCap = 'round'
  context.lineJoin = 'round'
  if (mark.tool === 'highlighter') {
    context.globalAlpha = 0.32
    context.lineWidth = Math.max(12, mark.width * 4)
  }
  if (mark.tool === 'pen' || mark.tool === 'highlighter') {
    context.beginPath()
    context.moveTo(start.x, start.y)
    for (const point of mark.points.slice(1)) context.lineTo(point.x, point.y)
    context.stroke()
  } else if (mark.tool === 'rectangle') {
    context.strokeRect(start.x, start.y, end.x - start.x, end.y - start.y)
  } else if (mark.tool === 'ellipse') {
    context.beginPath()
    context.ellipse(
      (start.x + end.x) / 2,
      (start.y + end.y) / 2,
      Math.abs(end.x - start.x) / 2,
      Math.abs(end.y - start.y) / 2,
      0,
      0,
      Math.PI * 2
    )
    context.stroke()
  } else if (mark.tool === 'arrow') {
    const angle = Math.atan2(end.y - start.y, end.x - start.x)
    const head = Math.max(12, mark.width * 4)
    context.beginPath()
    context.moveTo(start.x, start.y)
    context.lineTo(end.x, end.y)
    context.lineTo(
      end.x - head * Math.cos(angle - Math.PI / 6),
      end.y - head * Math.sin(angle - Math.PI / 6)
    )
    context.moveTo(end.x, end.y)
    context.lineTo(
      end.x - head * Math.cos(angle + Math.PI / 6),
      end.y - head * Math.sin(angle + Math.PI / 6)
    )
    context.stroke()
  } else if (mark.tool === 'text') {
    context.font = `600 ${mark.fontSize}px system-ui`
    context.textBaseline = 'top'
    context.fillText(mark.text, start.x, start.y)
  }
  context.restore()
}
