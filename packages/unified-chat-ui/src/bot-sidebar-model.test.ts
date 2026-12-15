import assert from 'node:assert/strict'
import test from 'node:test'
import type { SidebarState } from '@noop-build/agent-runtime-contracts'
import {
  dropSectionInSidebar,
  groupBotSidebar,
  groupTeamSidebar,
  teamGroupTitle,
  latestMessagePreview,
  moveBotInSidebar,
  moveSectionInSidebar,
} from './bot-sidebar-model'
import { teamMessageBanner } from './team-message'

const emptySidebarState = (): SidebarState => ({
  sections: [],
  pinnedBotIds: [],
  hiddenBotIds: [],
  expandedBotIds: [],
  archivedThreadIds: {},
  lastViewedAt: {},
  threadTitles: {},
  groupTitles: {},
})

const bots = [
  { botId: 'noop', name: 'Noop', createdAt: '2026-11-01T00:00:00Z' },
  { botId: 'chem', name: 'chemistry', createdAt: '2026-11-02T00:00:00Z' },
  { botId: 'reviewer', name: 'reviewer', createdAt: '2026-11-03T00:00:00Z' },
  { botId: 'stem', name: 'stemina', createdAt: '2026-11-04T00:00:00Z' },
]

function thread(threadId: string, recencyAt: string, extra: { preview?: string; state?: string } = {}) {
  return {
    threadId,
    projectId: 'local-1',
    preview: extra.preview ?? '',
    recencyAt,
    status: { state: extra.state ?? 'idle' },
  }
}

function group(state: Partial<SidebarState>, query?: string) {
  return groupBotSidebar({
    bots,
    threadBots: { leader: 'chem', member: 'reviewer', mine: 'reviewer', gone: 'deleted-bot', old: 'chem' },
    threads: [
      thread('leader', '2026-11-20T02:00:00Z', { preview: 'Bot sidebar design' }),
      thread('member', '2026-11-20T02:05:00Z'),
      thread('mine', '2026-11-20T01:00:00Z'),
      thread('unmapped', '2026-11-19T00:00:00Z'),
      thread('gone', '2026-11-18T00:00:00Z'),
      thread('old', '2026-11-17T00:00:00Z', { preview: 'archived tutoring ledger' }),
      thread('closed', '2026-11-20T03:00:00Z', { state: 'closed' }),
    ],
    parties: [
      { teamId: 't1', role: 'leader', threadId: 'leader' },
      { teamId: 't1', role: 'member', threadId: 'member' },
    ],
    teams: [{ teamId: 't1', leaderThreadId: 'leader' }],
    state: { ...emptySidebarState(), ...state },
    titleOf: (t) => t.preview || 'New thread',
    query,
  })
}

test('groupBotSidebar nests members under the leader chat and places bots in pinned, sections, unassigned', () => {
  const groups = group({
    pinnedBotIds: ['stem'],
    sections: [{ id: 's1', name: 'Medical', collapsed: false, botIds: ['chem', 'stem'] }],
    archivedThreadIds: { old: '2026-11-20T00:00:00Z' },
    lastViewedAt: { leader: '2026-11-20T01:00:00Z', mine: '2026-11-20T01:00:00Z' },
  })

  assert.deepEqual(groups.pinned.map((e) => e.bot.botId), ['stem'])
  assert.deepEqual(groups.sections.map((g) => g.bots.map((e) => e.bot.botId)), [['chem']])
  // Unassigned by latest activity: reviewer (01:00) before noop (no chats, created 11-01).
  assert.deepEqual(groups.unassigned.map((e) => e.bot.botId), ['reviewer', 'noop'])

  const chem = groups.sections[0]!.bots[0]!
  assert.deepEqual(chem.chats.map((c) => c.thread.threadId), ['leader'])
  assert.deepEqual(chem.chats[0]!.members.map((m) => m.thread.threadId), ['member'])
  assert.equal(chem.unread, true)

  // The recruited bot does not list the member thread among its own chats.
  const reviewer = groups.unassigned[0]!
  assert.deepEqual(reviewer.chats.map((c) => c.thread.threadId), ['mine'])
  assert.equal(reviewer.unread, false)

  // Unmapped threads and threads of deleted bots are not attributed to any bot.
  assert.deepEqual(groups.unassigned[1]!.chats, [])
  assert.deepEqual(groups.archived.map((a) => [a.thread.threadId, a.botId]), [['old', 'chem']])
})

test('groupBotSidebar hides hidden bots and archived leaders members; search finds hidden bots and archived chats', () => {
  const plain = group({ hiddenBotIds: ['reviewer'], archivedThreadIds: { leader: '2026-11-20T00:00:00Z' } })
  assert.equal([...plain.unassigned, ...plain.pinned].some((e) => e.bot.botId === 'reviewer'), false)
  const chem = plain.unassigned.find((e) => e.bot.botId === 'chem')!
  assert.deepEqual(chem.chats.map((c) => c.thread.threadId), ['old'])

  const searched = group({ hiddenBotIds: ['reviewer'], archivedThreadIds: { old: '2026-11-20T00:00:00Z' } }, 'tutoring')
  assert.deepEqual(searched.unassigned.map((e) => e.bot.botId), ['chem'])
  const match = searched.unassigned[0]!
  assert.equal(match.forceExpanded, true)
  assert.deepEqual(match.chats.map((c) => [c.thread.threadId, c.archived]), [['old', true]])

  const byName = group({ hiddenBotIds: ['reviewer'] }, 'review')
  assert.deepEqual(byName.unassigned.map((e) => [e.bot.botId, e.hidden]), [['reviewer', true]])
})

test('moveBotInSidebar keeps a bot in exactly one place', () => {
  const state: SidebarState = {
    ...emptySidebarState(),
    pinnedBotIds: ['a'],
    sections: [
      { id: 's1', name: 'One', collapsed: false, botIds: ['b', 'c'] },
      { id: 's2', name: 'Two', collapsed: true, botIds: [] },
    ],
  }
  const toSection = moveBotInSidebar(state, 'a', { kind: 'section', sectionId: 's1', anchor: { id: 'c', after: false } })
  assert.deepEqual(toSection.pinnedBotIds, [])
  assert.deepEqual(toSection.sections.map((s) => s.botIds), [['b', 'a', 'c'], []])

  const toPinned = moveBotInSidebar({ ...state, ...toSection }, 'c', { kind: 'pinned' })
  assert.deepEqual(toPinned.pinnedBotIds, ['c'])
  assert.deepEqual(toPinned.sections.map((s) => s.botIds), [['b', 'a'], []])

  const toUnassigned = moveBotInSidebar({ ...state, ...toPinned }, 'b', { kind: 'unassigned' })
  assert.deepEqual(toUnassigned.sections.map((s) => s.botIds), [['a'], []])

  assert.deepEqual(moveSectionInSidebar(state.sections, 's2', 0).map((s) => s.id), ['s2', 's1'])
})

test('moveBotInSidebar drops before or after the row under the pointer, in both directions', () => {
  const state: SidebarState = {
    ...emptySidebarState(),
    pinnedBotIds: ['p1', 'p2'],
    sections: [{ id: 's1', name: 'One', collapsed: false, botIds: ['a', 'b', 'c', 'd'] }],
  }
  const order = (target: Parameters<typeof moveBotInSidebar>[2], botId: string) =>
    moveBotInSidebar(state, botId, target).sections[0]!.botIds
  // Down by one: "a" on the bottom half of "b".
  assert.deepEqual(order({ kind: 'section', sectionId: 's1', anchor: { id: 'b', after: true } }, 'a'), ['b', 'a', 'c', 'd'])
  // "a" on the top half of "b" stays where it is.
  assert.deepEqual(order({ kind: 'section', sectionId: 's1', anchor: { id: 'b', after: false } }, 'a'), ['a', 'b', 'c', 'd'])
  // Down to the last slot: "a" after "d".
  assert.deepEqual(order({ kind: 'section', sectionId: 's1', anchor: { id: 'd', after: true } }, 'a'), ['b', 'c', 'd', 'a'])
  // Up: "d" before "b".
  assert.deepEqual(order({ kind: 'section', sectionId: 's1', anchor: { id: 'b', after: false } }, 'd'), ['a', 'd', 'b', 'c'])
  // Dropped on itself: unchanged.
  assert.deepEqual(order({ kind: 'section', sectionId: 's1', anchor: { id: 'c', after: true } }, 'c'), ['a', 'b', 'c', 'd'])
  // Pinned: "p1" after "p2".
  assert.deepEqual(moveBotInSidebar(state, 'p1', { kind: 'pinned', anchor: { id: 'p2', after: true } }).pinnedBotIds, ['p2', 'p1'])
})

test('dropSectionInSidebar moves a section before or after another, including to the last position', () => {
  const sections = ['s1', 's2', 's3'].map((id) => ({ id, name: id, collapsed: false, botIds: [] }))
  const ids = (anchor: { id: string; after: boolean }, moving: string) =>
    dropSectionInSidebar(sections, moving, anchor).map((s) => s.id)
  assert.deepEqual(ids({ id: 's2', after: true }, 's1'), ['s2', 's1', 's3'])
  assert.deepEqual(ids({ id: 's3', after: true }, 's1'), ['s2', 's3', 's1'])
  assert.deepEqual(ids({ id: 's1', after: false }, 's3'), ['s3', 's1', 's2'])
  assert.deepEqual(ids({ id: 's2', after: false }, 's2'), ['s1', 's2', 's3'])
  // Move down (post-removal index), as the section menu does.
  assert.deepEqual(moveSectionInSidebar(sections, 's1', 1).map((s) => s.id), ['s2', 's1', 's3'])
})

test('a team-message batch and a quiet NO_REPLY are never the chat preview; the last thing someone said is', () => {
  const text = (value: string) => [{ type: 'text', text: value }]
  const preview = latestMessagePreview({
    turns: {
      data: [
        { items: [{ type: 'userMessage', content: text('Fix the login test') }, { type: 'agentMessage', text: 'Recruited an implementer.' }] },
        {
          items: [
            { type: 'userMessage', content: text(`${teamMessageBanner(2, 'leader')}\nTeam: leader = Noop`) },
            { type: 'agentMessage', text: 'NO_REPLY' },
          ],
        },
      ],
    },
  })
  assert.equal(preview, 'Recruited an implementer.')
})

test('groupBotSidebar search matches a section by name and shows all of its bots', () => {
  const groups = group(
    {
      sections: [
        { id: 's1', name: 'Medical', collapsed: true, botIds: ['chem', 'stem'] },
        { id: 's2', name: 'Agentic', collapsed: false, botIds: ['noop'] },
      ],
    },
    'medic'
  )
  assert.deepEqual(groups.sections.map((g) => [g.section.name, g.bots.map((e) => e.bot.botId)]), [
    ['Medical', ['chem', 'stem']],
  ])
  assert.equal(groups.sections[0]!.bots[0]!.forceExpanded, false)
  assert.deepEqual(groups.unassigned, [])
})

test('groupTeamSidebar lists teams with members under open, unarchived leader chats, newest activity first', () => {
  const party = (teamId: string, name: string, role: 'leader' | 'member', threadId: string | null, createdAt: string) => ({
    teamId,
    name,
    role,
    threadId,
    createdAt,
  })
  const groups = (state: Partial<SidebarState> = {}, query?: string) =>
    groupTeamSidebar({
      teams: [
        { teamId: 't1', leaderThreadId: 'lead1', createdAt: '2026-11-20T01:00:00Z' },
        { teamId: 't2', leaderThreadId: 'lead2', createdAt: '2026-11-20T03:00:00Z' },
        { teamId: 'solo', leaderThreadId: 'lead3', createdAt: '2026-11-20T04:00:00Z' },
        { teamId: 'closed', leaderThreadId: 'shut', createdAt: '2026-11-20T05:00:00Z' },
      ],
      parties: [
        party('t1', 'chemistry', 'leader', 'lead1', '2026-11-20T01:00:00Z'),
        party('t1', 'tester', 'member', 'm2', '2026-11-20T01:02:00Z'),
        party('t1', 'reviewer', 'member', 'm1', '2026-11-20T01:01:00Z'),
        party('t2', 'Noop', 'leader', 'lead2', '2026-11-20T03:00:00Z'),
        party('t2', 'stemina', 'member', null, '2026-11-20T03:01:00Z'),
        party('solo', 'alone', 'leader', 'lead3', '2026-11-20T04:00:00Z'),
        party('closed', 'gone', 'leader', 'shut', '2026-11-20T05:00:00Z'),
        party('closed', 'gone2', 'member', null, '2026-11-20T05:00:00Z'),
      ],
      messages: [
        { teamId: 't1', from: 'reviewer', body: 'first', sequence: 1, createdAt: '2026-11-20T06:00:00Z' },
        { teamId: 't1', from: 'leader', body: '**Done**: shipped\nsecond line', sequence: 2, createdAt: '2026-11-20T06:01:00Z' },
      ],
      threads: [
        thread('lead1', '2026-11-20T01:00:00Z', { preview: 'Fix login' }),
        thread('m1', '2026-11-20T01:00:00Z'),
        thread('m2', '2026-11-20T01:00:00Z', { state: 'closed' }),
        thread('lead2', '2026-11-20T03:00:00Z', { preview: 'Docs pass' }),
        thread('lead3', '2026-11-20T04:00:00Z', { preview: 'Solo' }),
        thread('shut', '2026-11-20T05:00:00Z', { state: 'closed' }),
      ],
      state: { ...emptySidebarState(), ...state },
      query,
    })

  const all = groups()
  assert.deepEqual(all.map((g) => g.team.teamId), ['t1', 't2'])
  const [t1, t2] = all
  assert.equal(t1!.title, 'chemistry, reviewer, tester')
  assert.deepEqual(t1!.parties.map((p) => p.name), ['chemistry', 'reviewer', 'tester'])
  assert.deepEqual(t1!.partyThreads.map((t) => t.threadId), ['lead1', 'm1'])
  assert.equal(t1!.preview, 'chemistry: Done: shipped')
  assert.equal(t1!.latestAt, '2026-11-20T06:01:00Z')
  assert.equal(t2!.preview, '')
  assert.equal(t2!.latestAt, '2026-11-20T03:00:00Z')

  assert.deepEqual(groups({ archivedThreadIds: { lead1: '2026-11-21T00:00:00Z' } }).map((g) => g.team.teamId), ['t2'])
  assert.deepEqual(groups({}, 'noop, stem').map((g) => g.team.teamId), ['t2'])
  assert.deepEqual(groups({}, 'TESTER').map((g) => g.team.teamId), ['t1'])
})

test('teamGroupTitle prefers the rename, then the generated title, then the deduplicated party names', () => {
  const parties = [{ name: 'UI Polish' }, { name: 'UI Polish-worker' }, { name: 'UI Polish' }]
  const title = (groupTitles: Record<string, string>, autoTitles?: Record<string, string>) =>
    teamGroupTitle({ teamId: 't1', parties, state: { groupTitles }, autoTitles })
  assert.equal(title({}), 'UI Polish, UI Polish-worker')
  assert.equal(title({}, { t1: 'Sidebar polish' }), 'Sidebar polish')
  assert.equal(title({ t1: 'My group' }, { t1: 'Sidebar polish' }), 'My group')
})
