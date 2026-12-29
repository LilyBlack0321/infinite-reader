import assert from 'node:assert/strict'
import test from 'node:test'
import type { Word } from '../book/layout.ts'
import { formatEdgeExcerpt } from './edgeExcerpt.ts'

function word(text: string, s: number, e = s + text.length, space = false): Word {
  return { text, x: 0, w: 10, font: '16px serif', s, e, space, size: 16 }
}

test('formatEdgeExcerpt restores spaces across wrapped Latin lines and paragraph boundaries', () => {
  const lines = [
    { words: [word('and', 0, 4, true), word('the', 4, 8, false)] },
    { words: [word('three', 8, 14, true), word('Queen.', 14, 20, false)] },
    { words: [word('First', 20, 26, true), word('came', 26, 30, false)] },
  ]
  assert.equal(formatEdgeExcerpt(lines), 'and the three Queen. First came')
})

test('formatEdgeExcerpt keeps soft-wrapped hyphenated compounds and CJK lines unsplit', () => {
  const hyphenLines = [
    { words: [word('astronomer-', 0, 11, false)] },
    { words: [word('physicians', 11, 21, false)] },
  ]
  assert.equal(formatEdgeExcerpt(hyphenLines), 'astronomer-physicians')

  const cjkLines = [
    { words: [word('印', 0), word('刷', 1), word('术', 2)] },
    { words: [word('把', 3), word('知', 4), word('识', 5)] },
  ]
  assert.equal(formatEdgeExcerpt(cjkLines), '印刷术把知识')

  const spacedMixed = [
    { words: [word('2022', 0, 5, false)] },
    { words: [word('年', 5), word('之', 6), word('前', 7)] },
  ]
  assert.equal(formatEdgeExcerpt(spacedMixed), '2022 年之前')
})
