/** How a bot writes its intro. Shown in the session digest and by `noop-orch intro`. */
export const BOT_INTRO_PROMPT = [
  'Your intro is the one sentence the user reads beside your name when choosing which bot to talk to.',
  'Set it with `noop-orch intro --set "<sentence>"`. Start with "Good at" or "Useful when", at most 140 characters, in the language the user writes in.',
  'Base it on your charter, your memory and the work you have done well in your chats, not on everything you could attempt.',
].join('\n')

/** The digest line under a bot's intro once it has one. */
export const BOT_INTRO_KEEP_CURRENT =
  'Keep your intro current: when your memory or your work changes what you are good at, run `noop-orch intro --set "<sentence>"`.'
