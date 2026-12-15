/** The labels a bot can carry. Noop owns this list; a bot picks its own from it (stored in `BotRecord.capabilities`). */
export const BOT_LABELS: readonly { label: string; description: string }[] = [
  { label: 'coding', description: 'Writes new code and features.' },
  { label: 'debugging', description: 'Finds the cause of a failure and fixes it.' },
  { label: 'testing', description: 'Writes and runs tests; verifies that work behaves as intended.' },
  { label: 'refactoring', description: 'Restructures existing code without changing what it does.' },
  { label: 'code-review', description: 'Reviews diffs for bugs, regressions and risk.' },
  { label: 'security', description: 'Finds and fixes security and privacy problems.' },
  { label: 'performance', description: 'Measures and speeds up slow code.' },
  { label: 'frontend', description: 'Builds user interfaces in code.' },
  { label: 'backend', description: 'Builds servers, APIs and data storage.' },
  { label: 'mobile', description: 'Builds iOS and Android apps.' },
  { label: 'devops', description: 'Builds, deploys and operates: CI, releases, infrastructure.' },
  { label: 'data', description: 'Queries, cleans and analyzes data.' },
  { label: 'ui-design', description: 'Designs layout, hierarchy, typography and motion.' },
  { label: 'accessibility', description: 'Makes interfaces usable for everyone.' },
  { label: 'research', description: 'Reads sources and code to answer a question, with citations.' },
  { label: 'analysis', description: 'Compares options and recommends one.' },
  { label: 'planning', description: 'Breaks a goal into steps and assigns them.' },
  { label: 'summarization', description: 'Condenses long material to what matters.' },
  { label: 'docs', description: 'Writes technical documentation.' },
  { label: 'copywriting', description: 'Writes marketing and product copy.' },
  { label: 'editing', description: 'Improves the wording of existing text.' },
  { label: 'product-marketing', description: 'Positions a product and plans how to present it.' },
]

/** Most labels one bot may pick. */
export const BOT_LABELS_PICK_MAX = 4

/** How a bot picks its labels. Shown in the session digest and by `noop-orch labels`. */
export const BOT_LABELS_PROMPT = [
  'Labels tell the user and other bots what you are good at; they are how you get picked for work.',
  `Pick 1 to ${BOT_LABELS_PICK_MAX} from Noop's list. Run \`noop-orch labels\` to see the list, then \`noop-orch labels --set a,b\` to set yours.`,
  'Pick the work your charter names and the work you have done well in your chats, not everything you could attempt.',
  'Prefer the specific label to the general one, and fewer accurate labels to more. With no charter and no history yet, pick from the task you were just given.',
  'Pick again when your work changes: `--set` replaces all of your labels.',
].join('\n')
