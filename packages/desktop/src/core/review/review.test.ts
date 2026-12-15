import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildReviewInput,
  buildReviewPrompt,
  groupFindingsByPriority,
  parseReviewResult,
  REVIEW_DIFF_MAX_CHARS,
  REVIEW_RUBRIC,
  runReview,
  CURSOR_REVIEW_DEFAULT_MODEL,
  type GitExec,
  type ReviewHost,
} from './index.ts'

const SAMPLE_DIFF = 'diff --git a/src/a.ts b/src/a.ts\n+const x = 1\n'

const VALID_JSON = JSON.stringify({
  findings: [
    {
      title: '[P1] Off-by-one in cursor',
      body: 'The loop skips the last page.',
      priority: 1,
      confidence_score: 0.8,
      code_location: { file: 'src/a.ts', line_range: { start: 3, end: 5 } },
    },
  ],
  overall_correctness: 'patch is incorrect',
  overall_explanation: 'Pagination drops the last page.',
  overall_confidence_score: 0.7,
})

function fakeGit(responses: Record<string, string>): { exec: GitExec; calls: string[][] } {
  const calls: string[][] = []
  const exec: GitExec = async (args) => {
    calls.push(args)
    const key = args.join(' ')
    if (!(key in responses)) throw new Error(`unexpected git ${key}`)
    return responses[key]
  }
  return { exec, calls }
}

test('prompt contains rubric markers, JSON keys, diff and custom instructions', () => {
  for (const marker of ['P0', 'P1', 'P2', 'P3', 'introduced', 'do NOT modify']) {
    assert.ok(REVIEW_RUBRIC.includes(marker), marker)
  }
  for (const key of ['"findings"', '"title"', '"body"', '"priority"', '"confidence_score"', '"code_location"', '"file"', '"line_range"', '"overall_correctness"', '"overall_explanation"', '"overall_confidence_score"']) {
    assert.ok(REVIEW_RUBRIC.includes(key), key)
  }
  const prompt = buildReviewPrompt({ targetDescription: 'Commit abc', diff: SAMPLE_DIFF, customInstructions: 'Focus on auth.' })
  assert.ok(prompt.startsWith(REVIEW_RUBRIC))
  assert.ok(prompt.includes('Commit abc'))
  assert.ok(prompt.includes(SAMPLE_DIFF))
  assert.ok(prompt.includes('Focus on auth.'))
})

test('buildReviewInput: uncommitted changes includes diff and untracked listing', async () => {
  const { exec } = fakeGit({ 'diff HEAD': SAMPLE_DIFF, 'ls-files --others --exclude-standard': 'new.ts\nother.ts\n' })
  const input = await buildReviewInput({ type: 'uncommittedChanges' }, '/repo', exec)
  assert.ok(input.diff.includes(SAMPLE_DIFF))
  assert.ok(input.diff.includes('  new.ts\n  other.ts'))
  assert.equal(input.truncated, false)
  assert.match(input.description, /Uncommitted/)
})

test('buildReviewInput: base branch diffs against merge base', async () => {
  const { exec, calls } = fakeGit({ 'merge-base HEAD main': 'deadbeef\n', 'diff deadbeef': SAMPLE_DIFF })
  const input = await buildReviewInput({ type: 'baseBranch', branch: 'main' }, '/repo', exec)
  assert.deepEqual(calls, [['merge-base', 'HEAD', 'main'], ['diff', 'deadbeef']])
  assert.equal(input.diff, SAMPLE_DIFF)
  assert.match(input.description, /main/)
})

test('buildReviewInput: commit uses git show', async () => {
  const { exec } = fakeGit({ 'show abc123': SAMPLE_DIFF })
  const input = await buildReviewInput({ type: 'commit', sha: 'abc123', title: 'Fix paging' }, '/repo', exec)
  assert.equal(input.diff, SAMPLE_DIFF)
  assert.equal(input.description, 'Commit abc123: Fix paging')
})

test('buildReviewInput: custom uses uncommitted diff', async () => {
  const { exec } = fakeGit({ 'diff HEAD': SAMPLE_DIFF, 'ls-files --others --exclude-standard': '' })
  const input = await buildReviewInput({ type: 'custom', instructions: 'Check auth' }, '/repo', exec)
  assert.equal(input.diff, SAMPLE_DIFF)
  assert.match(input.description, /custom instructions/)
})

test('buildReviewInput: truncates oversized diffs keeping head and tail', async () => {
  const big = `HEAD-MARK${'x'.repeat(REVIEW_DIFF_MAX_CHARS * 2)}TAIL-MARK`
  const { exec } = fakeGit({ 'show abc': big })
  const input = await buildReviewInput({ type: 'commit', sha: 'abc' }, '/repo', exec)
  assert.equal(input.truncated, true)
  assert.ok(input.diff.length <= REVIEW_DIFF_MAX_CHARS)
  assert.ok(input.diff.startsWith('HEAD-MARK'))
  assert.ok(input.diff.endsWith('TAIL-MARK'))
  assert.match(input.diff, /chars truncated/)
})

test('parseReviewResult: bare JSON', () => {
  const result = parseReviewResult(VALID_JSON)
  assert.equal(result.parseError, undefined)
  assert.equal(result.findings.length, 1)
  assert.equal(result.findings[0].priority, 1)
  assert.deepEqual(result.findings[0].code_location, { file: 'src/a.ts', line_range: { start: 3, end: 5 } })
  assert.equal(result.overall_correctness, 'patch is incorrect')
  assert.equal(result.overall_confidence_score, 0.7)
})

test('parseReviewResult: fenced JSON block', () => {
  const result = parseReviewResult(`Here is the review:\n\`\`\`json\n${VALID_JSON}\n\`\`\`\n`)
  assert.equal(result.findings.length, 1)
  assert.equal(result.overall_explanation, 'Pagination drops the last page.')
})

test('parseReviewResult: JSON embedded in prose with braces in strings', () => {
  const embedded = JSON.stringify({
    findings: [{ title: 'Bad {brace} handling', body: 'uses `}` wrongly', priority: 2, confidence_score: 0.6, code_location: { absolute_file_path: '/r/b.ts', line_range: { start: 1, end: 2 } } }],
    overall_correctness: 'patch is incorrect',
    overall_explanation: 'x',
    overall_confidence_score: 0.5,
  })
  const result = parseReviewResult(`I looked at {the code}. Result: ${embedded} Thanks.`)
  assert.equal(result.parseError, undefined)
  assert.equal(result.findings[0].title, 'Bad {brace} handling')
  assert.equal(result.findings[0].code_location?.file, '/r/b.ts')
})

test('parseReviewResult: garbage falls back with parseError', () => {
  const result = parseReviewResult('The patch looks fine to me.')
  assert.equal(result.parseError, true)
  assert.equal(result.findings.length, 1)
  assert.equal(result.findings[0].title, 'Unparseable review')
  assert.equal(result.findings[0].priority, 2)
  assert.equal(result.findings[0].body, 'The patch looks fine to me.')
  assert.equal(result.overall_confidence_score, 0)
})

test('parseReviewResult: clamps priority and confidence, drops malformed findings', () => {
  const result = parseReviewResult(
    JSON.stringify({
      findings: [
        { title: 'Too high', body: '', priority: 9, confidence_score: 3 },
        { title: 'Too low', body: '', priority: -2.4, confidence_score: -1 },
        { title: '[P0] Tagged only', body: '' },
        { body: 'no title' },
        'not an object',
      ],
      overall_correctness: 'maybe',
      overall_confidence_score: 'x',
    })
  )
  assert.deepEqual(
    result.findings.map((f) => [f.title, f.priority, f.confidence_score]),
    [
      ['Too high', 3, 1],
      ['Too low', 0, 0],
      ['[P0] Tagged only', 0, 0.5],
    ]
  )
  assert.equal(result.overall_correctness, 'patch is incorrect')
  const groups = groupFindingsByPriority(result.findings)
  assert.equal(groups[0].length, 2)
  assert.equal(groups[3].length, 1)
})

function fakeHost(overrides: Partial<ReviewHost> = {}) {
  const turns: Parameters<ReviewHost['runTurn']>[0][] = []
  const host: ReviewHost = {
    git: fakeGit({ 'diff HEAD': SAMPLE_DIFF, 'ls-files --others --exclude-standard': '' }).exec,
    runTurn: async (input) => {
      turns.push(input)
      return { text: VALID_JSON }
    },
    ...overrides,
  }
  return { host, turns }
}

test('runReview: non-codex harness uses prompt path', async () => {
  const { host, turns } = fakeHost()
  const run = await runReview({ harness: 'claude', accountRef: 'acct', target: { type: 'uncommittedChanges' }, cwd: '/repo' }, host)
  assert.equal(run.path, 'prompt')
  assert.equal(turns.length, 1)
  assert.equal(turns[0].harness, 'claude')
  assert.equal(turns[0].accountRef, 'acct')
  assert.ok(turns[0].prompt.includes(REVIEW_RUBRIC))
  assert.ok(turns[0].prompt.includes(SAMPLE_DIFF))
  assert.equal(run.result.findings.length, 1)
  assert.equal(run.truncated, false)
})

test('runReview: codex with native hook uses native path', async () => {
  const nativeCalls: unknown[] = []
  const { host, turns } = fakeHost({
    runCodexNativeReview: async (input) => {
      nativeCalls.push(input)
      return { text: VALID_JSON }
    },
  })
  const target = { type: 'uncommittedChanges' as const }
  const run = await runReview({ harness: 'codex', modelRef: 'gpt', target, cwd: '/repo' }, host)
  assert.equal(run.path, 'native')
  assert.equal(turns.length, 0)
  assert.deepEqual(nativeCalls, [{ accountRef: undefined, modelRef: 'gpt', cwd: '/repo', target }])
  assert.equal(run.result.findings[0].priority, 1)
})

test('runReview: codex native only covers uncommitted changes; other targets use the prompt', async () => {
  const nativeCalls: unknown[] = []
  const { host, turns } = fakeHost({
    git: fakeGit({ 'show abc': SAMPLE_DIFF }).exec,
    runCodexNativeReview: async (input) => {
      nativeCalls.push(input)
      return { text: VALID_JSON }
    },
  })
  const run = await runReview(
    { harness: 'codex', target: { type: 'commit', sha: 'abc', title: null }, cwd: '/repo' },
    host
  )
  assert.equal(run.path, 'prompt')
  assert.equal(nativeCalls.length, 0)
  assert.equal(turns.length, 1)
})

test('parseReviewResult reads Codex native rendered review text', () => {
  const result = parseReviewResult(
    [
      'The change drops the null check.',
      '',
      'Full review comments:',
      '',
      '- [P1] Null dereference on empty list — /repo/src/a.ts:10-12',
      '  `items[0]` is read before the length check.',
      '  Crashes on empty input.',
      '- [P3] Typo in log — /repo/src/b.ts:3-3',
      '  Minor.',
    ].join('\n')
  )
  assert.equal(result.parseError, undefined)
  assert.equal(result.overall_explanation, 'The change drops the null check.')
  assert.deepEqual(
    result.findings.map((f) => [f.priority, f.code_location?.file, f.code_location?.line_range.start]),
    [
      [1, '/repo/src/a.ts', 10],
      [3, '/repo/src/b.ts', 3],
    ]
  )
  assert.equal(result.findings[0].body, '`items[0]` is read before the length check.\nCrashes on empty input.')
})

test('runReview: codex without native hook falls back to prompt path', async () => {
  const { host, turns } = fakeHost()
  const run = await runReview({ harness: 'codex', target: { type: 'custom', instructions: 'Check auth' }, cwd: '/repo' }, host)
  assert.equal(run.path, 'prompt')
  assert.equal(turns.length, 1)
  assert.ok(turns[0].prompt.includes('Check auth'))
})

test('runReview: cursor defaults to Auto Cost, tells the reviewer the repo path, and reports answered approvals', async () => {
  const approvals = { allowed: 1, denied: 1, answered: [
    { decision: 'allow' as const, subject: 'git show HEAD' },
    { decision: 'deny' as const, subject: 'rm -rf x' },
  ] }
  const { host, turns } = fakeHost({
    runTurn: async (input) => {
      turns.push(input)
      return { text: VALID_JSON, approvals }
    },
  })
  const run = await runReview(
    { harness: 'cursor', target: { type: 'uncommittedChanges' }, cwd: '/projects/site/personal-site' },
    host
  )
  assert.equal(turns[0].modelRef, CURSOR_REVIEW_DEFAULT_MODEL)
  assert.ok(turns[0].prompt.includes('git -C /projects/site/personal-site show'))
  assert.deepEqual(run.approvals, approvals)

  // An explicit model wins; other harnesses get no default; zero answered approvals are omitted.
  const second = fakeHost()
  const quiet = await runReview(
    { harness: 'cursor', modelRef: 'gpt-5', target: { type: 'uncommittedChanges' }, cwd: '/repo' },
    second.host
  )
  assert.equal(second.turns[0].modelRef, 'gpt-5')
  assert.equal('approvals' in quiet, false)
  const third = fakeHost()
  await runReview({ harness: 'claude', target: { type: 'uncommittedChanges' }, cwd: '/repo' }, third.host)
  assert.equal(third.turns[0].modelRef, undefined)
})
