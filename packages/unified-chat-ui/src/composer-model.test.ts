import assert from 'node:assert/strict'
import test from 'node:test'
import {
  composerPromptParts,
  composerSkillQuery,
  computeComposerSendState,
  deriveContextUsageSummary,
  formatContextTokenCount,
  matchComposerSlashCommands,
  permissionModeLabel,
  resolveAutoApprovalChoiceId,
} from './composer-model'

test('a known dollar token selects the exact catalog skill for the turn', () => {
  const skill = {
    slug: 'agentic-python--claude',
    name: 'Agentic Python',
    description: 'Review Python changes',
    skillFilePath: '/skills/agentic-python/SKILL.md',
  }
  const prompt = 'Use $agentic-python--claude then mention $agentic-python--claude and $HOME'
  assert.deepEqual(composerPromptParts(prompt, [skill]), [
    { type: 'text', text: prompt },
    { type: 'skill', name: skill.slug, skillRef: skill.skillFilePath },
  ])
  assert.deepEqual(composerSkillQuery('Use $agentic-python then check', 9), {
    query: 'agen',
    start: 4,
    end: 19,
  })
})

test('computeComposerSendState matches Orca polymorphic Send/Stop/Steer button states', () => {
  // 1. Idle + empty -> disabled Send
  const idleEmpty = computeComposerSendState({
    draft: '   ',
    attachments: [],
    isWorking: false,
  })
  assert.equal(idleEmpty.stops, false)
  assert.equal(idleEmpty.primaryAction, 'send')
  assert.equal(idleEmpty.sendButtonDisabled, true)

  // 2. Idle + draft -> enabled Send
  const idleDraft = computeComposerSendState({
    draft: 'Fix the race condition',
    attachments: [],
    isWorking: false,
  })
  assert.equal(idleDraft.stops, false)
  assert.equal(idleDraft.primaryAction, 'send')
  assert.equal(idleDraft.sendButtonDisabled, false)

  // 3. Working + empty -> Stop button
  const workingEmpty = computeComposerSendState({
    draft: '',
    attachments: [],
    isWorking: true,
    canStop: true,
  })
  assert.equal(workingEmpty.stops, true)
  assert.equal(workingEmpty.primaryAction, 'stop')
  assert.equal(workingEmpty.sendButtonDisabled, false)

  // 4. Working + Stopping -> disabled Stop button
  const stopping = computeComposerSendState({
    draft: '',
    attachments: [],
    isWorking: true,
    isStopping: true,
    canStop: true,
  })
  assert.equal(stopping.stops, true)
  assert.equal(stopping.sendButtonDisabled, true)

  // 5. Working + draft with queue default -> Send (Queue) primary, Steer alternate
  const workingQueue = computeComposerSendState({
    draft: 'Also update tests',
    attachments: [],
    isWorking: true,
    followUpBehavior: 'queue',
    offersFollowUpChoice: true,
  })
  assert.equal(workingQueue.stops, false)
  assert.equal(workingQueue.primaryAction, 'queue')
  assert.equal(workingQueue.alternateSend, 'steer')
  assert.equal(workingQueue.chordSteersHead, true)

  // 6. Working + draft with steer default -> Steer primary, Queue alternate
  const workingSteer = computeComposerSendState({
    draft: 'Switch to Vitest',
    attachments: [],
    isWorking: true,
    followUpBehavior: 'steer',
    offersFollowUpChoice: true,
  })
  assert.equal(workingSteer.stops, false)
  assert.equal(workingSteer.primaryAction, 'steer')
  assert.equal(workingSteer.alternateSend, 'queue')
  assert.equal(workingSteer.chordSteersHead, false)
})

test('resolveAutoApprovalChoiceId enforces 4-tier Orca permission modes', () => {
  const choices = [
    { choiceId: 'allow_once', label: 'Allow once', decision: 'allow' as const, scope: 'once' as const },
    { choiceId: 'allow_session', label: 'Allow for session', decision: 'allow' as const, scope: 'session' as const },
    { choiceId: 'deny', label: 'Deny', decision: 'deny' as const },
  ]

  const fileEditApproval = {
    action: {
      type: 'fileChange' as const,
      changes: [{ path: { relativePath: 'src/index.ts' }, changeKind: 'update' as const }],
    },
    choices,
  }
  const safeCommandApproval = {
    action: {
      type: 'command' as const,
      command: 'pnpm test',
    },
    choices,
  }
  const destructiveCommandApproval = {
    action: {
      type: 'command' as const,
      command: 'rm -rf /tmp/build',
    },
    choices,
  }

  assert.equal(permissionModeLabel('ask'), 'Ask for approval')
  assert.equal(permissionModeLabel('accept-edits'), 'Accept edits')
  assert.equal(permissionModeLabel('auto'), 'Approve for me')
  assert.equal(permissionModeLabel('full-access'), 'Full access')

  assert.equal(resolveAutoApprovalChoiceId(fileEditApproval, 'ask'), null)
  assert.equal(resolveAutoApprovalChoiceId(fileEditApproval, 'accept-edits'), 'allow_once')
  assert.equal(resolveAutoApprovalChoiceId(safeCommandApproval, 'accept-edits'), null)
  assert.equal(resolveAutoApprovalChoiceId(safeCommandApproval, 'auto'), 'allow_once')
  assert.equal(resolveAutoApprovalChoiceId(destructiveCommandApproval, 'auto'), null)
  assert.equal(resolveAutoApprovalChoiceId(destructiveCommandApproval, 'full-access'), 'allow_once')
  const sessionOnlyApproval = {
    ...safeCommandApproval,
    choices: choices.filter((c) => c.choiceId !== 'allow_once'),
  }
  assert.equal(resolveAutoApprovalChoiceId(sessionOnlyApproval, 'full-access'), 'allow_session')
})

test('matchComposerSlashCommands filters slash suggestions', () => {
  const all = matchComposerSlashCommands('/')
  assert.ok(all.some((item) => item.id === 'plan'))
  assert.ok(all.some((item) => item.id === 'permissions'))
  assert.equal(matchComposerSlashCommands('/pl')[0]?.id, 'plan')
  assert.equal(matchComposerSlashCommands('hello /plan').length, 0)
  assert.equal(matchComposerSlashCommands('/plan now').length, 0)
})

test('deriveContextUsageSummary computes Orca-aligned context ring readout, breakdown rows, and fallback estimates', () => {
  assert.equal(formatContextTokenCount(42_000), '42k')
  assert.equal(formatContextTokenCount(48_200), '48.2k')
  assert.equal(formatContextTokenCount(1_000_000), '1M')
  assert.equal(formatContextTokenCount(999_960), '1M')

  // Fresh empty thread -> 0 / 272k for GPT-5.6 / GPT-6
  const emptySummary = deriveContextUsageSummary({
    modelRef: 'codex/openai/gpt-5.6-luna',
    turns: [],
    showZeroWhenEmpty: true,
  })
  assert.ok(emptySummary)
  assert.equal(emptySummary.usedTokens, 0)
  assert.equal(emptySummary.windowTokens, 272_000)
  assert.equal(emptySummary.percentage, 0)
  assert.equal(emptySummary.estimated, false)

  // Reported usage prefers `last` occupancy over cumulative `total`
  const reported = deriveContextUsageSummary({
    usage: {
      total: {
        totalTokens: 600_000,
        inputTokens: 500_000,
        cachedInputTokens: 80_000,
        cacheWriteInputTokens: 0,
        outputTokens: 20_000,
        reasoningOutputTokens: 0,
      },
      last: {
        totalTokens: 50_000,
        inputTokens: 15_000,
        cachedInputTokens: 30_000,
        cacheWriteInputTokens: 0,
        outputTokens: 5_000,
        reasoningOutputTokens: 0,
      },
      modelContextWindow: 200_000,
    },
  })
  assert.ok(reported)
  assert.equal(reported.usedTokens, 50_000)
  assert.equal(reported.windowTokens, 200_000)
  assert.equal(reported.percentage, 25)
  assert.equal(reported.estimated, false)
  assert.ok(reported.rows?.some((r) => r.name === 'Cached context'))
})
