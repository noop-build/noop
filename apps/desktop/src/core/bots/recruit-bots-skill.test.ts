import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { RECRUIT_BOTS_SKILL_MD } from '../recruit-bots-skill'

test('the shipped recruit-bots skill matches skills/recruit-bots/SKILL.md', async () => {
  const source = await readFile(path.join(__dirname, '../../../../../skills/recruit-bots/SKILL.md'), 'utf8')
  assert.equal(RECRUIT_BOTS_SKILL_MD, source)
  assert.doesNotMatch(source, /TODO/)
})
