import assert from 'node:assert/strict'
import { test } from 'node:test'
import { shellCommandGroups } from './shell-command-group'

test('groups scripts and npm goals while keeping a shared shell result together', () => {
  assert.deepEqual(shellCommandGroups('cd /app && node a.js && npx tsx b.ts'), ['node'])
  assert.deepEqual(shellCommandGroups("python -c 'print(1)' && /usr/bin/python3.12 script.py"), ['python'])
  assert.deepEqual(shellCommandGroups('npm test && npm run build 2>&1'), ['npm run build', 'npm test'])
  assert.deepEqual(shellCommandGroups("node <<'JS'\nconsole.log('npm test && python')\nJS"), ['node'])
  assert.deepEqual(shellCommandGroups('my-custom-tool arg'), ['my-custom-tool'])
})
