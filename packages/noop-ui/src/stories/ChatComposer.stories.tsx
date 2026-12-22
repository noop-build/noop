import { useRef, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fn, userEvent, within } from 'storybook/test'
import { X } from 'lucide-react'
import { ChatComposer, type ChatComposerHandle, type ChatComposerRejectReason, type ComposerAttachment } from '../index'

const PIXEL =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="56" height="56"><rect width="56" height="56" fill="#7c9cbf"/><circle cx="28" cy="24" r="10" fill="#f2f2f2"/></svg>'
  )

const attached: ComposerAttachment[] = [
  { id: 'a-1', name: 'before.png', mediaType: 'image/png', url: PIXEL, previewUrl: PIXEL },
  { id: 'a-2', name: 'consent-notes.pdf', mediaType: 'application/pdf', url: 'data:application/pdf;base64,' },
]

const meta = {
  title: 'Composer/ChatComposer',
  component: ChatComposer,
  args: { onSubmit: fn(), onStop: fn(), placeholder: 'Ask anything' },
  decorators: [
    (Story) => (
      <div style={{ width: 720, padding: 16 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ChatComposer>

export default meta
type Story = StoryObj<typeof meta>

export const Empty: Story = { name: 'Empty' }

export const WithAttachments: Story = {
  name: 'Attached image and file',
  render: (args) => {
    const [attachments, setAttachments] = useState(attached)
    return (
      <ChatComposer
        {...args}
        defaultValue="Compare these with last visit."
        attachments={attachments}
        onAttachmentsChange={setAttachments}
      />
    )
  },
}

export const Rejected: Story = {
  name: 'Rejected file (too large)',
  args: { maxFileBytes: 1024, accept: 'image/*' },
  render: (args) => {
    const [rejected, setRejected] = useState<string | null>(null)
    return (
      <ChatComposer
        {...args}
        onFilesRejected={(files: File[], reason: ChatComposerRejectReason) =>
          setRejected(`${files.map((f) => f.name).join(', ')}: ${reason}`)
        }
        footer={
          rejected ? (
            <p role="alert" className="ucu:mt-1.5 ucu:px-1 ucu:text-xs ucu:text-destructive">
              Not attached: {rejected}
            </p>
          ) : null
        }
      />
    )
  },
  play: async ({ canvasElement }) => {
    const input = canvasElement.querySelector<HTMLInputElement>('input[type="file"]')!
    const big = new File([new Uint8Array(4096)], 'scan.png', { type: 'image/png' })
    // The hidden input has pointer-events: none, like a real visually hidden picker.
    await userEvent.setup({ pointerEventsCheck: 0 }).upload(input, big)
    await expect(await within(canvasElement).findByRole('alert')).toHaveTextContent('scan.png: size')
  },
}

export const Streaming: Story = {
  name: 'Streaming (Stop)',
  args: { status: 'streaming' },
}

export const CustomAttachments: Story = {
  name: 'Custom attachment strip (renderAttachment)',
  render: (args) => {
    const [attachments, setAttachments] = useState(attached)
    return (
      <ChatComposer
        {...args}
        attachments={attachments}
        onAttachmentsChange={setAttachments}
        attachmentsClassName="ucu:flex-col ucu:gap-1"
        renderAttachment={(attachment, { remove, removeLabel }) => (
          <span className="ucu:flex ucu:items-center ucu:gap-2 ucu:text-xs ucu:text-muted-foreground">
            <span className="ucu:truncate">{attachment.name}</span>
            <button type="button" aria-label={removeLabel} onClick={remove} className="ucu:cursor-pointer">
              <X className="ucu:size-3" aria-hidden="true" />
            </button>
          </span>
        )}
      />
    )
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: 'Remove before.png' }))
    await expect(canvas.queryByText('before.png')).toBeNull()
    await expect(canvas.getByText('consent-notes.pdf')).toBeVisible()
  },
}

export const SendButtonProps: Story = {
  name: 'Send button props',
  args: {
    defaultValue: 'Book Ava tomorrow at 10',
    sendButtonProps: { 'aria-label': 'Send to Macey', 'data-hook': 'assistant-send', className: 'ucu:rounded-md' },
  },
  play: async ({ canvasElement }) => {
    const send = within(canvasElement).getByRole('button', { name: 'Send to Macey' })
    await expect(send).toHaveAttribute('data-hook', 'assistant-send')
  },
}

export const DropZone: Story = {
  name: 'Host drop zone (addFiles)',
  args: { accept: 'image/*' },
  render: (args) => {
    const composer = useRef<ChatComposerHandle>(null)
    return (
      <div
        data-testid="drop-zone"
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault()
          composer.current?.addFiles(Array.from(event.dataTransfer.files))
        }}
        className="ucu:rounded-lg ucu:border ucu:border-dashed ucu:p-3 ucu:pt-16"
      >
        <ChatComposer {...args} ref={composer} />
      </div>
    )
  },
  play: async ({ canvasElement }) => {
    const zone = within(canvasElement).getByTestId('drop-zone')
    const data = new DataTransfer()
    data.items.add(new File(['<svg xmlns="http://www.w3.org/2000/svg" width="56" height="56"><rect width="56" height="56" fill="#7c9cbf"/></svg>'], 'dropped.svg', { type: 'image/svg+xml' }))
    zone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }))
    await expect(await within(canvasElement).findByRole('button', { name: 'Remove dropped.svg' })).toBeVisible()
  },
}
