import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  buildTranslationCanvasSpec,
  cleanLookupTerm,
  ecdictShardKey,
  formatDictEntryAsNote,
  formatDictTags,
  formatDshModelLabel,
  isDictionaryCandidate,
  isEnglishSelection,
  lookupEcdict,
  parseEntryLines,
  parseExchange,
  type EcdictShard,
} from './dictionary.ts'

const dictDir = fileURLToPath(new URL('../../public/dict/ecdict-v1', import.meta.url))

function diskShardLoader(key: string): Promise<EcdictShard> {
  const file = path.join(dictDir, `${key}.json`)
  const data = JSON.parse(fs.readFileSync(file, 'utf8')) as EcdictShard
  return Promise.resolve(data)
}

test('isEnglishSelection shows translate button only for English selections', () => {
  assert.equal(isEnglishSelection('ruthless'), true)
  assert.equal(isEnglishSelection("larks' tongues"), true)
  assert.equal(isEnglishSelection('self-interested parliament'), true)
  assert.equal(isEnglishSelection('Lock Cromwell in a deep dungeon in the morning.'), true)

  assert.equal(isEnglishSelection(''), false)
  assert.equal(isEnglishSelection('1520'), false)
  assert.equal(isEnglishSelection('残酷的铁原阻击战'), false)
  assert.equal(isEnglishSelection('这本书写了 Thomas Cromwell'), false)
  assert.equal(isEnglishSelection('AI 工具'), false)
  assert.equal(isEnglishSelection('a'), false)
})

test('isDictionaryCandidate distinguishes short lookup terms from full sentences', () => {
  assert.equal(isDictionaryCandidate('ruthless'), true)
  assert.equal(isDictionaryCandidate("  'gaolers,' "), true)
  assert.equal(isDictionaryCandidate('self-interested'), true)
  assert.equal(isDictionaryCandidate('half-made'), true)
  assert.equal(isDictionaryCandidate('Lock Cromwell in a deep dungeon'), false)
  assert.equal(isDictionaryCandidate('hello world.'), false)
  assert.equal(cleanLookupTerm("“larks' tongues,”"), "larks' tongues")
})

test('parseExchange, parseEntryLines, and formatDictTags format metadata cleanly', () => {
  assert.deepEqual(parseExchange('0:gaoler/1:s'), { lemma: 'gaoler', labels: [] })
  assert.deepEqual(parseExchange('p:went/d:gone/i:going/3:goes'), {
    labels: ['过去式 went', '过去分词 gone', '现在分词 going', '第三人称单数 goes'],
  })
  assert.deepEqual(parseEntryLines('n. 牢狱\n[法] 监狱看守'), [
    { pos: 'n.', text: '牢狱' },
    { pos: '', text: '[法] 监狱看守' },
  ])
  assert.deepEqual(parseEntryLines('s without mercy or pity\nn someone who guards prisoners', true), [
    { pos: 'adj.', text: 'without mercy or pity' },
    { pos: 'n.', text: 'someone who guards prisoners' },
  ])
  assert.deepEqual(
    formatDictTags({
      word: 'ruthless',
      key: 'ruthless',
      phonetic: '',
      translation: '',
      definition: '',
      collins: 2,
      oxford: true,
      tag: 'cet6 ky toefl ielts',
      bnc: 7587,
      frq: 0,
      exchange: '',
    }),
    ['Oxford 3000', 'CET-6', '考研', 'TOEFL', 'IELTS'],
  )
})

test('real ECDICT shards resolve Wolf Hall words, lemmas, possessives, and compounds', async () => {
  assert.match(ecdictShardKey('gaoler'), /^[0-9a-f]{2}$/)

  const gaolers = await lookupEcdict("gaolers'", diskShardLoader)
  assert.ok(gaolers, 'expected gaolers to resolve')
  assert.equal(gaolers.entry.key, 'gaolers')
  assert.equal(gaolers.lemmaEntry?.key, 'gaoler')

  const fluctuates = await lookupEcdict('fluctuates', diskShardLoader)
  assert.ok(fluctuates, 'expected fluctuates to resolve')
  assert.equal(fluctuates.lemmaEntry?.key, 'fluctuate')

  const moulding = await lookupEcdict('moulding', diskShardLoader)
  assert.ok(moulding, 'expected moulding to resolve')
  assert.ok(moulding.entry.translation.length > 0 && moulding.entry.definition.length > 0)

  const selfInterested = await lookupEcdict('self-interested', diskShardLoader)
  assert.ok(selfInterested, 'expected self-interested to resolve')

  const halfMade = await lookupEcdict('half-made', diskShardLoader)
  assert.ok(halfMade?.parts && halfMade.parts.length === 2, 'expected hyphenated half-made compound fallback')
  assert.equal(halfMade.parts[0]!.key, 'half')
  assert.equal(halfMade.parts[1]!.key, 'made')

  const note = formatDictEntryAsNote(gaolers)
  assert.match(note, /gaolers/)
  assert.match(note, /原形：gaoler/)

  const wordSpec = buildTranslationCanvasSpec({
    queryText: "gaolers'",
    dictResult: gaolers,
    aiResult: {
      translation: '狱卒（此处指塔牢看守）。',
      keyTerms: [{ term: 'gaoler', meaning: '英式拼写，美式为 jailer' }],
      nuance: '带有历史讽刺语境。',
      model: 'dsh:deepseek/deepseek-v4-pro',
    },
    bookTitle: 'Wolf Hall',
  })
  assert.equal(wordSpec.kind, 'freeform')
  assert.match(wordSpec.title, /gaolers/)
  assert.ok(wordSpec.blocks.some((b) => b.heading === '英汉释义'))
  assert.ok(wordSpec.blocks.some((b) => b.heading === '语境精解'))
  assert.match(wordSpec.footer ?? '', /原形 gaoler/)

  const sentenceSpec = buildTranslationCanvasSpec({
    queryText: "Lock Cromwell in a deep dungeon in the morning, and when you come back that night he'll be sitting on a plush cushion eating larks' tongues.",
    dictResult: null,
    aiResult: {
      translation: '早上把克伦威尔关进深牢，晚上回来他正坐在毛绒软垫上吃云雀舌头。',
      keyTerms: [{ term: "larks' tongues", meaning: '云雀舌头（借指奢靡珍馐）' }],
      nuance: '夸张讽刺。',
      model: 'deepseek-flash',
    },
    bookTitle: 'Wolf Hall',
  })
  assert.equal(sentenceSpec.kind, 'freeform')
  assert.ok(sentenceSpec.blocks.some((b) => b.heading === '原文'))
  assert.ok(sentenceSpec.blocks.some((b) => b.heading === '语境译文'))
  assert.match(sentenceSpec.footer ?? '', /Wolf Hall/)

  assert.equal(formatDshModelLabel('dsh:deepseek/deepseek-v4-pro'), 'deepseek/deepseek-v4-pro')
  assert.equal(formatDshModelLabel('dsh:'), '')
  assert.equal(formatDshModelLabel('deepseek-flash'), null)
  assert.equal(formatDshModelLabel(undefined), null)

  const dshSentenceSpec = buildTranslationCanvasSpec({
    queryText: 'So now get up.',
    dictResult: null,
    aiResult: {
      translation: '那就起来吧。',
      model: 'dsh:deepseek/deepseek-v4-pro',
    },
    bookTitle: 'Wolf Hall',
  })
  assert.equal(dshSentenceSpec.footer, 'DSH · deepseek/deepseek-v4-pro · Wolf Hall')
})
