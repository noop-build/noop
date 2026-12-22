import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'
import { ActivityGroup } from '../agent'
import { imageGenDone, imageGenRunning, imageView, webSearchDone, webSearchFailed, webSearchRunning } from './fixtures'

const meta = {
  title: 'Transcript/ActivityGroup/WebSearchAndImages',
  component: ActivityGroup,
  args: { onSelectThread: fn() },
} satisfies Meta<typeof ActivityGroup>

export default meta
type Story = StoryObj<typeof meta>

export const WebSearchCompleted: Story = {
  name: 'webSearch · completed',
  args: { items: [webSearchDone] },
}

export const WebSearchInProgress: Story = {
  name: 'webSearch · in progress',
  args: { items: [webSearchRunning] },
}

export const WebSearchFailed: Story = {
  name: 'webSearch · failed',
  args: { items: [webSearchFailed] },
}

export const ImageView: Story = {
  name: 'imageView · completed (ViewedImagesStrip)',
  args: { items: [imageView] },
}

export const ImageGeneration: Story = {
  name: 'imageGeneration · completed',
  args: { items: [imageGenDone] },
}

export const ImageGenerationInProgress: Story = {
  name: 'imageGeneration · in progress',
  args: { items: [imageGenRunning] },
}
