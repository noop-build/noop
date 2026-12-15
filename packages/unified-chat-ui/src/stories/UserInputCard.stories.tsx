import type { Meta, StoryObj } from '@storybook/react-vite'
import { fn } from 'storybook/test'
import { UserInputCard } from '../index'
import { inputMulti, inputMultiQuestion, inputSecret, inputSingle } from './fixtures'

const meta = {
  title: 'Cards/UserInputCard',
  component: UserInputCard,
  args: { disabled: false, onSubmit: fn() },
} satisfies Meta<typeof UserInputCard>

export default meta
type Story = StoryObj<typeof meta>

export const SingleSelect: Story = {
  name: 'Single select',
  args: { request: inputSingle },
}

export const MultiSelect: Story = {
  name: 'Multi select (max 2)',
  args: { request: inputMulti },
}

export const TwoQuestions: Story = {
  name: 'Two questions, allowOther + free text',
  args: { request: inputMultiQuestion },
}

export const SecretAnswer: Story = {
  name: 'Secret free-text answer',
  args: { request: inputSecret },
}

export const Disabled: Story = {
  name: 'Disabled',
  args: { request: inputSingle, disabled: true },
}
