import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  computeDraftHash,
  countJournalWords,
  deriveJournalTitle,
  formatHighlightSnippet,
  formatJournalExportMarkdown,
  journalSummary,
  journalThreadId,
  sanitizeJournalTags,
} from './journal.ts'

describe('shared/journal', () => {
  it('counts CJK ideographs and Latin words while stripping Markdown markers', () => {
    const md = `# 第一章笔记\n\n这段话讨论了 **Silk Road** 的贸易与 \`merchant\` 网络。\n\n> [原文](/book/b1#passage=0:1:5)\n\n\`\`\`ts\nconst ignored = 123\n\`\`\``
    // CJK: 第一章笔记(5) + 这段话讨论了(6) + 的贸易与(4) + 网络(2) + 原文(2) = 19
    // Latin: Silk, Road, merchant = 3
    assert.equal(countJournalWords(md), 22)
    assert.equal(countJournalWords('   \n\n  '), 0)
  })

  it('sanitizes tags deduplicating case-insensitively and stripping leading #', () => {
    assert.deepEqual(
      sanitizeJournalTags([' #历史 ', 'history', 'HISTORY', '  ', '人物', '历史']),
      ['历史', 'history', '人物'],
    )
    assert.equal(sanitizeJournalTags(Array.from({ length: 20 }, (_, i) => `t${i}`)).length, 12)
  })

  it('derives titles and summaries cleanly', () => {
    assert.equal(deriveJournalTitle(' 自定义标题 ', '# 忽略'), '自定义标题')
    assert.equal(deriveJournalTitle('', '## 丝路上的粟特商人\n正文内容'), '丝路上的粟特商人')
    assert.equal(deriveJournalTitle('', '没有标题的第一行读书笔记内容'), '没有标题的第一行读书笔记内容')
    assert.equal(journalSummary('**加粗** 与 `代码` 摘要', 6), '加粗 与…')
    assert.equal(journalThreadId('abc123'), 'journal:abc123')
  })

  it('computes stable hashes and exports readable Markdown snippets', () => {
    assert.equal(computeDraftHash('alpha'), computeDraftHash('alpha'))
    assert.notEqual(computeDraftHash('alpha'), computeDraftHash('beta'))

    const snippet = formatHighlightSnippet('第一行\n第二行', '我的批注', '/book/b1#passage=2:10:20', '定位原文')
    assert.equal(snippet, '> 第一行\n> 第二行\n> — [定位原文](/book/b1#passage=2:10:20)\n\n我的批注')

    const exported = formatJournalExportMarkdown(
      {
        id: 'j1',
        bookId: 'b1',
        title: '读后感',
        contentMd: '核心观点如下。',
        tags: ['历史', '精读'],
        wordCount: 6,
        agentThreadId: 'journal:j1',
        createdAt: 1,
        updatedAt: 2,
      },
      { bookTitle: '丝路书简', bookAuthor: '示例作者' },
    )
    assert.match(exported, /^# 读后感\n\n> 《丝路书简》 · 示例作者 ｜ #历史 #精读\n\n核心观点如下。\n$/)
  })
})
