import assert from 'node:assert/strict'
import test from 'node:test'
import { toolFlowPhase } from './tool-flow-model'

test('tool flow shows a running line while the input streams or waits', () => {
  assert.equal(toolFlowPhase({ state: 'input-streaming' }), 'running')
  assert.equal(toolFlowPhase({ state: 'input-available' }), 'running')
})

test('tool flow shows the card only for an approval the user must give', () => {
  assert.equal(toolFlowPhase({ state: 'approval-requested', approval: {} }), 'card')
  assert.equal(toolFlowPhase({ state: 'approval-requested', approval: { isAutomatic: true } }), 'none')
})

test('tool flow shows saving after an approval and nothing after a pending denial', () => {
  assert.equal(toolFlowPhase({ state: 'approval-responded', approval: { approved: true } }), 'saving')
  assert.equal(toolFlowPhase({ state: 'approval-responded', approval: { approved: false } }), 'none')
})

test('tool flow maps output and error states', () => {
  assert.equal(toolFlowPhase({ state: 'output-available' }), 'done')
  assert.equal(toolFlowPhase({ state: 'output-error' }), 'error')
})

test('tool flow leaves a denied line only for a plain user denial', () => {
  assert.equal(toolFlowPhase({ state: 'output-denied', approval: { approved: false } }), 'denied')
  assert.equal(toolFlowPhase({ state: 'output-denied', approval: { approved: false, reason: 'Wrong day' } }), 'none')
  assert.equal(toolFlowPhase({ state: 'output-denied', approval: { approved: false, isAutomatic: true } }), 'none')
})

test('tool flow ignores unknown states', () => {
  assert.equal(toolFlowPhase({ state: 'something-new' }), 'none')
})
