import type { Meta, StoryObj } from '@storybook/react-vite'
import type { CSSProperties } from 'react'
import { fn } from 'storybook/test'
import { ApprovalCard } from '../agent'
import {
  ChatComposer,
  ChatRoot,
  Message,
  MessageContent,
  MessageResponse,
} from '../index'
import { Button, Popover, PopoverContent, PopoverTrigger } from '../ui'
import { approvalCommand } from './fixtures'

const meta = {
  title: 'Theme/Contract',
} satisfies Meta

export default meta
type Story = StoryObj<typeof meta>

function Sample() {
  return (
    <div className="ucu:space-y-4">
      <Message from="user">
        <MessageContent>Compare the consent notes with last visit.</MessageContent>
      </Message>
      <ApprovalCard approval={approvalCommand} disabled={false} onRespond={fn()} />
      <ChatComposer onSubmit={fn()} defaultValue="Looks right, go ahead." />
    </div>
  )
}

export const CustomAccent: Story = {
  name: 'Custom accent (ChatRoot accent)',
  render: () => (
    <ChatRoot accent="#3f82e8">
      <Sample />
    </ChatRoot>
  ),
}

export const NestedLightInDark: Story = {
  name: 'Nested light scope inside dark, with an open popover',
  render: () => (
    <ChatRoot theme="dark" className="ucu:rounded-lg ucu:bg-background ucu:p-4">
      <MessageResponse>Outer scope: **dark** tokens.</MessageResponse>
      <ChatRoot theme="light" className="ucu:mt-3 ucu:rounded-lg ucu:border ucu:bg-background ucu:p-4 ucu:pb-24">
        <MessageResponse>Inner scope: **light** tokens. The popover portals here and stays light.</MessageResponse>
        <Popover open>
          <PopoverTrigger asChild>
            <Button variant="outline" className="ucu:mt-3">
              Options
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start">Popover inside the light scope.</PopoverContent>
        </Popover>
      </ChatRoot>
    </ChatRoot>
  ),
}

export const HostTypeScale: Story = {
  name: 'Host type scale (--chat-text-md 13px)',
  render: () => (
    <div style={{ '--chat-text-md': '13px', '--chat-text-sm': '12px' } as CSSProperties}>
      <MessageResponse>{'### Booking\nAva Martin, **tomorrow 10:00**. Body text, headings and the composer follow `--chat-text-md`.'}</MessageResponse>
      <ChatComposer onSubmit={fn()} defaultValue="Move it to 11:00." className="ucu:mt-3" />
    </div>
  ),
}
