import assert from 'node:assert/strict'
import test from 'node:test'
import { downmixToMono, inputLevel, insertAtCaret } from './dictation-model'

test('insertAtCaret spaces the text from neighbouring words', () => {
  assert.deepEqual(insertAtCaret('', 0, 0, ' Book Ava '), { value: 'Book Ava', caret: 8 })
  assert.deepEqual(insertAtCaret('Hi', 2, 2, 'there'), { value: 'Hi there', caret: 8 })
  assert.deepEqual(insertAtCaret('Hi ', 3, 3, 'there'), { value: 'Hi there', caret: 8 })
  assert.deepEqual(insertAtCaret('Book at 10', 4, 4, 'Ava'), { value: 'Book Ava at 10', caret: 8 })
  assert.deepEqual(insertAtCaret('Book Bob now', 5, 8, 'Ava'), { value: 'Book Ava now', caret: 8 })
  assert.deepEqual(insertAtCaret('Hi', 2, 2, '  '), { value: 'Hi', caret: 2 })
})

test('downmixToMono averages channels', () => {
  const mono = downmixToMono([Float32Array.from([1, 0.5]), Float32Array.from([0, 0.5])])
  assert.deepEqual(Array.from(mono), [0.5, 0.5])
})

test('inputLevel is 0 for silence and capped at 1', () => {
  assert.equal(inputLevel(new Float32Array(8)), 0)
  assert.equal(inputLevel(Float32Array.from([1, -1])), 1)
})
