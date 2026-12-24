import type { Meta, StoryObj } from '@storybook/react-vite'
import { useState } from 'react'
import { ColorPicker } from '../ui'

const meta = {
  title: 'Controls/ColorPicker',
} satisfies Meta

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {
  name: 'Area, hue slider and hex field',
  render: () => {
    const [color, setColor] = useState('#0e8c95')
    return (
      <div className="ucu:flex ucu:items-start ucu:gap-4">
        <div className="ucu:rounded-lg ucu:border ucu:bg-popover ucu:p-3">
          <ColorPicker value={color} onChange={setColor} />
        </div>
        <code className="ucu:font-mono ucu:text-xs ucu:text-muted-foreground">{color}</code>
      </div>
    )
  },
}

export const Gray: Story = {
  name: 'A gray keeps the hue while dragging',
  render: () => {
    const [color, setColor] = useState('#808080')
    return (
      <div className="ucu:rounded-lg ucu:border ucu:bg-popover ucu:p-3">
        <ColorPicker value={color} onChange={setColor} />
      </div>
    )
  },
}
