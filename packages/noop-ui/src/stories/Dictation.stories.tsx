import { useEffect, useRef, type ReactNode } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fn, userEvent, within } from 'storybook/test'
import { ChatComposer, DictationButton, type ChatComposerHandle } from '../index'

const SENTENCE = 'Move the review to Thursday at 10 am.'

// Stands in for the app's speech-to-text.
const fakeTranscribe = async (audio: Float32Array, sampleRate: 16000) => {
  console.info(`transcribe: ${audio.length} samples at ${sampleRate} Hz`)
  await new Promise((resolve) => setTimeout(resolve, 400))
  return SENTENCE
}

function ComposerWithDictation(props: { onSubmit: () => void; defaultValue?: string }) {
  const composer = useRef<ChatComposerHandle>(null)
  return (
    <ChatComposer
      ref={composer}
      placeholder="Ask anything"
      onSubmit={props.onSubmit}
      defaultValue={props.defaultValue}
      toolbar={<DictationButton transcribe={fakeTranscribe} onText={(text) => composer.current?.insertText(text)} />}
    />
  )
}

/** Replaces getUserMedia with a tone whose volume swells, so the level meter moves without a real microphone. */
function FakeMicrophone({ children, deny = false }: { children: ReactNode; deny?: boolean }) {
  useEffect(() => {
    const devices = navigator.mediaDevices
    const original = devices.getUserMedia
    const contexts: AudioContext[] = []
    devices.getUserMedia = async () => {
      if (deny) throw new DOMException('Permission denied', 'NotAllowedError')
      const audio = new AudioContext()
      contexts.push(audio)
      const tone = audio.createOscillator()
      tone.frequency.value = 220
      const volume = audio.createGain()
      volume.gain.value = 0.12
      const swell = audio.createOscillator()
      swell.frequency.value = 2.5
      const swellDepth = audio.createGain()
      swellDepth.gain.value = 0.12
      swell.connect(swellDepth).connect(volume.gain)
      const out = audio.createMediaStreamDestination()
      tone.connect(volume).connect(out)
      tone.start()
      swell.start()
      return out.stream
    }
    return () => {
      devices.getUserMedia = original
      for (const audio of contexts) void audio.close()
    }
  }, [deny])
  return <>{children}</>
}

const meta = {
  title: 'Composer/Dictation',
  component: ComposerWithDictation,
  args: { onSubmit: fn() },
  decorators: [
    (Story) => (
      <div style={{ width: 720, padding: 16 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ComposerWithDictation>

export default meta
type Story = StoryObj<typeof meta>

export const RealMicrophone: Story = {
  name: 'Microphone (fake transcribe)',
  args: { defaultValue: 'Note:' },
}

export const FakeMic: Story = {
  name: 'Fake microphone',
  args: { defaultValue: 'Note:' },
  decorators: [(Story) => <FakeMicrophone><Story /></FakeMicrophone>],
}

export const Denied: Story = {
  name: 'Microphone denied',
  decorators: [(Story) => <FakeMicrophone deny><Story /></FakeMicrophone>],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement)
    await userEvent.click(canvas.getByRole('button', { name: 'Start dictation' }))
    await expect(await canvas.findByRole('alert')).toHaveTextContent('Microphone access denied')
  },
}
