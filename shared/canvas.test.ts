import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CANVAS_PAPER_THEME,
  compileCanvasSpec,
  estimateTextWidth,
  sceneBounds,
  wrapCanvasText,
} from './canvas.ts'

test('wrapCanvasText wraps long CJK text cleanly without dropping glyphs', () => {
  const src = '密克罗尼西亚三群岛（关岛除外，那是美国的领土）'
  const lines = wrapCanvasText(src, 130, 15)
  assert.ok(lines.length >= 2)
  assert.equal(lines.join(''), src)
})

test('estimateTextWidth weights CJK wider than Latin', () => {
  assert.ok(estimateTextWidth('日本', 15) > estimateTextWidth('jp', 15))
})

test('compileCanvasSpec(table) creates handwritten Excalidraw card with background behind cells and citation tags', () => {
  const scene = compileCanvasSpec({
    kind: 'table',
    title: '日本早期领土扩张时间表',
    columns: ['时间', '对象 / 地区', '方式', '结果'],
    rows: [
      ['1875', '千岛群岛', '吞并', '并入日本'],
      ['1904–1905', '俄国', '交战获胜', '控制台湾'],
      ['一战期间', '密克罗尼西亚三群岛（关岛除外）', '获战后奖赏', '接管原德属殖民地'],
    ],
    rowCitations: [[], [1], [2, 3]],
    footer: '来源：本书 p.207 及全书检索',
  }, 'test-table')

  assert.equal(scene.appState.currentItemFontFamily, CANVAS_PAPER_THEME.fontFamily)
  assert.equal(scene.appState.currentItemRoughness, CANVAS_PAPER_THEME.roughness)
  assert.equal(scene.elements[0].type, 'rectangle')
  assert.ok(scene.elements[0].id.startsWith('ir_bg_'))
  const texts = scene.elements.filter((e) => e.type === 'text').map((e) => String(e.text))
  assert.ok(texts.some((t) => t.includes('[1]')))
  assert.ok(texts.some((t) => t.includes('[2][3]')))
  assert.ok(texts.some((t) => t.includes('来源：本书 p.207')))
  const bounds = sceneBounds(scene)
  assert.ok(bounds.width >= 520 && bounds.height >= 240)
})

test('compileCanvasSpec(timeline) connects nodes with axis line and circles', () => {
  const scene = compileCanvasSpec({
    kind: 'timeline',
    title: '扩张节点',
    events: [
      { time: '1875', label: '吞并千岛群岛', detail: '北方边界扩展' },
      { time: '1910', label: '朝鲜成为附属国', citationIds: [4] },
    ],
  }, 'test-timeline')
  assert.ok(scene.elements.some((e) => e.type === 'ellipse'))
  assert.ok(scene.elements.some((e) => e.type === 'line'))
  assert.ok(scene.elements.some((e) => e.type === 'text' && String(e.text).includes('[4]')))
})

test('compileCanvasSpec(diagram) ignores invalid/self edges and emits arrows for valid edges', () => {
  const scene = compileCanvasSpec({
    kind: 'diagram',
    title: '因果链',
    direction: 'LR',
    nodes: [
      { id: 'a', label: '甲午战争胜利' },
      { id: 'b', label: '地区势力扩张', group: 'core', citationIds: [2] },
    ],
    edges: [
      { from: 'a', to: 'b', label: '推动' },
      { from: 'a', to: 'a', label: 'self' },
      { from: 'a', to: 'missing', label: 'bad' },
    ],
  }, 'test-diagram')
  const arrows = scene.elements.filter((e) => e.type === 'arrow')
  assert.equal(arrows.length, 1)
  assert.ok(scene.elements.some((e) => e.type === 'text' && String(e.text).includes('[2]')))
})

test('compileCanvasSpec(freeform) renders headings and body blocks', () => {
  const scene = compileCanvasSpec({
    kind: 'freeform',
    title: '核心要点',
    blocks: [
      { heading: '背景', body: '岛国扩张与列强竞争', citationIds: [1] },
      { body: '无标题补充段落' },
    ],
  }, 'test-freeform')
  const texts = scene.elements.filter((e) => e.type === 'text').map((e) => String(e.text))
  assert.ok(texts.some((t) => t.includes('背景')))
  assert.ok(texts.some((t) => t.includes('[1]')))
  assert.ok(texts.some((t) => t.includes('无标题补充段落')))
})
