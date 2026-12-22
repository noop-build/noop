import type { Meta, StoryObj } from '@storybook/react-vite'
import { useRef } from 'react'
import { TurnRail, UnifiedTurnTranscript } from '../agent'
import { longConversationTurns } from './fixtures'

// The rail sits beside a scrolling transcript inside an `@container/chat` ancestor, as in ConversationWorkspace.
function RailWithTranscript() {
  const viewportRef = useRef<HTMLDivElement | null>(null)
  return (
    // Wider than the preview column: the rail needs an 816px chat.
    <div className="ucu:@container/chat ucu:relative ucu:left-1/2 ucu:h-[640px] ucu:w-[min(1100px,calc(100vw-36px))] ucu:-translate-x-1/2 ucu:overflow-hidden ucu:rounded-lg ucu:border ucu:border-border">
      <div ref={viewportRef} className="ucu:h-full ucu:overflow-y-auto">
        <UnifiedTurnTranscript turns={longConversationTurns} approvals={[]} userInputs={[]} />
      </div>
      <TurnRail threadId="story-turn-rail" turns={longConversationTurns} viewportRef={viewportRef} onNavigate={() => {}} />
    </div>
  )
}

const meta = {
  title: 'Transcript/TurnRail',
  component: RailWithTranscript,
} satisfies Meta<typeof RailWithTranscript>

export default meta

export const TwentyFiveTurns: StoryObj<typeof meta> = {}
