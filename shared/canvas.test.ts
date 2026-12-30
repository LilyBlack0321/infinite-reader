import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CANVAS_PAPER_THEME,
  DEFAULT_CARD_ROTATION,
  canvasItemToMarkdown,
  canvasKindLabel,
  compileCanvasSpec,
  compileCustomSceneWithDiagnostics,
  estimateTextWidth,
  fractionalOrderKey,
  isMermaidFallbackScene,
  normalizeElementOrderKeys,
  sceneBounds,
  stripInlineCitationMarkers,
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

test('canvasItemToMarkdown exports table, timeline, diagram, and freeform specs cleanly', () => {
  const anchor = { chapter: 0, start: 0, end: 10, quote: '原文' }
  const tableMd = canvasItemToMarkdown({
    title: '时间表',
    anchor,
    scene: null,
    spec: { kind: 'table', title: '时间表', columns: ['时间', '事件'], rows: [['1875', '吞并|千岛']], rowCitations: [[1]] },
  })
  assert.ok(tableMd.includes('| 时间 | 事件 |'))
  assert.ok(tableMd.includes('吞并\\|千岛 [1]'))

  const timelineMd = canvasItemToMarkdown({
    title: '轴',
    anchor,
    scene: null,
    spec: { kind: 'timeline', title: '轴', events: [{ time: '1910', label: '朝鲜', detail: '附属国', citationIds: [2] }] },
  })
  assert.ok(timelineMd.includes('- **1910** — 朝鲜 [2]：附属国'))

  const diagramMd = canvasItemToMarkdown({
    title: '图',
    anchor,
    scene: null,
    spec: { kind: 'diagram', title: '图', direction: 'LR', nodes: [{ id: 'a', label: '甲' }, { id: 'b', label: '乙' }], edges: [{ from: 'a', to: 'b', label: '导致' }] },
  })
  assert.ok(diagramMd.includes('```mermaid'))
  assert.ok(diagramMd.includes('a -->|导致| b'))
})

test('default card rotation is upright (0) and inline citation markers are stripped cleanly', () => {
  assert.equal(DEFAULT_CARD_ROTATION, 0)
  assert.equal(stripInlineCitationMarkers('成为经济强国 [9] [9]'), '成为经济强国')
  assert.equal(stripInlineCitationMarkers('美国拒绝石油贸易 [10][489]'), '美国拒绝石油贸易')
  assert.equal(stripInlineCitationMarkers('无引用的普通文本'), '无引用的普通文本')
})

test('compileCanvasSpec supports L1 matrix, cycle, bar_chart, and venn templates', () => {
  const matrix = compileCanvasSpec({
    kind: 'matrix',
    title: '战略权衡矩阵',
    xAxis: ['短期', '长期'],
    yAxis: ['低风险', '高收益'],
    quadrants: [
      { label: '速赢', items: ['巩固北方'], tone: 'amber', citationIds: [1] },
      { label: '核心押注', items: ['建立基地'], tone: 'sage' },
      { label: '观察', items: ['观望列强'] },
      { label: '谨慎', items: ['全面开战'], tone: 'rust' },
    ],
  }, 't-matrix')
  assert.equal(matrix.elements.filter((e) => e.type === 'arrow').length, 2)
  assert.ok(matrix.elements.some((e) => e.type === 'text' && String(e.text).includes('速赢 [1]')))

  const cycle = compileCanvasSpec({
    kind: 'cycle',
    title: '扩张反馈环',
    steps: [
      { label: '取得胜果', detail: '势力扩大' },
      { label: '野心增长' },
      { label: '再次冲突', citationIds: [2] },
    ],
  }, 't-cycle')
  assert.equal(cycle.elements.filter((e) => e.type === 'arrow').length, 3)
  assert.ok(cycle.elements.some((e) => e.type === 'ellipse'))
  assert.ok(cycle.elements.some((e) => e.type === 'text' && String(e.text).includes('[2]')))

  const bar = compileCanvasSpec({
    kind: 'bar_chart',
    title: '兵力对比',
    unit: '万',
    bars: [
      { label: '关东军', value: 75, note: '1941 年' },
      { label: '机动部队', value: 18, tone: 'slate' },
    ],
  }, 't-bar')
  assert.ok(bar.elements.some((e) => e.type === 'text' && String(e.text).includes('75 万')))
  assert.ok(bar.elements.some((e) => e.type === 'rectangle' && e.fillStyle === 'hachure'))

  const venn = compileCanvasSpec({
    kind: 'venn',
    title: '三方动因交集',
    sets: [
      { label: '经济', items: ['资源'], citationIds: [3] },
      { label: '政治', items: ['威望'] },
      { label: '军事', items: ['海权'] },
    ],
    overlap: '对外扩张',
  }, 't-venn')
  assert.equal(venn.elements.filter((e) => e.type === 'ellipse').length, 3)
  assert.ok(venn.elements.some((e) => e.type === 'text' && String(e.text).includes('经济 [3]')))
  assert.ok(venn.elements.some((e) => e.type === 'text' && String(e.text).includes('对外扩张')))
})

test('L2 mermaid fallback is flagged cleanly and exports fenced mermaid markdown', () => {
  const spec = {
    kind: 'mermaid' as const,
    title: '审批状态流',
    source: 'flowchart LR\n  A[提案] --> B{通过?}\n  B -->|是| C[执行]',
    footer: '基于划线整理',
  }
  const scene = compileCanvasSpec(spec, 't-mmd')
  assert.equal(isMermaidFallbackScene(scene), true)
  const md = canvasItemToMarkdown({ title: spec.title, spec, scene, anchor: { chapter: 0, start: 0, end: 10, quote: '' } })
  assert.ok(md.includes('```mermaid'))
  assert.ok(md.includes('A[提案] --> B{通过?}'))
  assert.equal(canvasKindLabel('mermaid'), 'Mermaid 图')

  // Upgraded scene without fallback rect is no longer treated as placeholder.
  const upgraded = compileCanvasSpec({ kind: 'freeform', title: 'ok', blocks: [{ body: 'done' }] }, 'ok')
  assert.equal(isMermaidFallbackScene(upgraded), false)
})

test('L3 scene composer snaps arrows to borders, auto-sizes CJK shapes, normalizes negative coords, and emits lint warnings', () => {
  const { scene, warnings } = compileCustomSceneWithDiagnostics({
    kind: 'scene',
    title: '自定义结构图',
    subtitle: '含边界吸附与重叠检测',
    primitives: [
      { type: 'rect', id: 'a', x: -120, y: -60, w: 60, h: 32, label: '这是一段很长的中文标题测试', tone: 'ochre' },
      { type: 'ellipse', id: 'b', x: 180, y: -40, w: 120, h: 80, label: '目标节点', tone: 'sage' },
      { type: 'rect', id: 'c', x: -100, y: -50, w: 120, h: 60, label: '故意重叠' },
      { type: 'arrow', from: 'a', to: 'b', label: '推动' },
      { type: 'arrow', from: 'a', to: 'ghost' },
      { type: 'path', id: 'badp', points: [[0, 0]] },
    ],
  }, 't-scene')

  assert.equal(scene.elements[0].id.startsWith('ir_bg_'), true)
  // All non-bg elements normalized inside positive coordinates
  assert.ok(scene.elements.every((el) => el.x >= 0 && el.y >= 0))
  // Shape 'a' expanded vertically/horizontally to accommodate long CJK text
  const rectA = scene.elements.find((e) => e.type === 'rectangle' && e.groupIds.includes('g_a'))
  assert.ok(rectA && rectA.width > 60 && rectA.height > 32)
  // Valid arrow a -> b rendered (ghost arrow skipped)
  assert.equal(scene.elements.filter((e) => e.type === 'arrow').length, 1)
  // Diagnostics report overlap, missing binding, and invalid path
  assert.ok(warnings.some((w) => w.startsWith('shape_overlap:')))
  assert.ok(warnings.includes('missing_binding:to=ghost'))
  assert.ok(warnings.includes('invalid_path:badp'))
  // Scene bounds stay accurate with negative arrow deltas
  const bounds = sceneBounds(scene)
  assert.ok(bounds.width >= 520 && bounds.height >= 160)
  // Markdown export summarizes new specs cleanly
  const md = canvasItemToMarkdown({
    title: '自由图解',
    anchor: { chapter: 0, start: 0, end: 5, quote: '' },
    scene,
    spec: { kind: 'scene', title: '自定义结构图', primitives: [{ type: 'rect', x: 0, y: 0, w: 100, h: 50, label: '节点一', sublabel: '细节' }] },
  })
  assert.ok(md.includes('节点一（细节）'))
})

test('generated and normalized scenes always carry valid strictly increasing Excalidraw fractional order keys', () => {
  const digits = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
  const assertValidOrderKeys = (elements: Array<{ index?: unknown; id?: string }>, label: string) => {
    let prev = ''
    for (const el of elements) {
      assert.equal(typeof el.index, 'string', `${label}: ${el.id} missing index`)
      const key = el.index as string
      const head = key[0]
      const intLen = head >= 'a' && head <= 'z' ? head.charCodeAt(0) - 97 + 2 : 90 - head.charCodeAt(0) + 2
      assert.ok(key.length >= intLen, `${label}: ${key} shorter than integer part`)
      assert.ok([...key.slice(1)].every((ch) => digits.includes(ch)), `${label}: ${key} has non-base62 char`)
      assert.ok(!key.slice(intLen).endsWith('0'), `${label}: ${key} ends with fractional zero`)
      if (prev) assert.ok(key > prev, `${label}: ${key} is not > ${prev}`)
      prev = key
    }
  }

  // Boundary across multiples of 10, 62, and 3844
  const keys = Array.from({ length: 4000 }, (_, i) => ({ id: `e${i}`, index: fractionalOrderKey(i) }))
  assertValidOrderKeys(keys, 'fractionalOrderKey[0..3999]')

  // L3 scene with 12+ primitives (> 30 elements, reproducing the a0030 crash case)
  const { scene } = compileCustomSceneWithDiagnostics({
    kind: 'scene',
    title: '五次战役总览',
    subtitle: '测试副标题',
    footer: '测试页脚',
    primitives: Array.from({ length: 12 }, (_, i) => ({
      type: 'rect' as const,
      id: `n${i}`,
      x: 0,
      y: i * 90,
      w: 320,
      h: 64,
      label: `阶段 ${i + 1}`,
      sublabel: '说明文字',
    })),
  }, 'order-key-scene')
  assert.ok(scene.elements.length > 30)
  assertValidOrderKeys(scene.elements, 'compileCustomSceneWithDiagnostics')

  // Legacy scene with a0000 / duplicate / a0030 keys gets repaired without mutating input
  const legacy = [
    { ...scene.elements[0], index: 'a0000' },
    { ...scene.elements[1], index: 'a0001' },
    { ...scene.elements[2], index: 'a0001' },
    { ...scene.elements[3], index: 'a0030' },
    { ...scene.elements[4], index: 'a0001' },
  ]
  const repaired = normalizeElementOrderKeys(legacy)
  assertValidOrderKeys(repaired, 'repaired legacy scene')
  assert.equal(legacy[3].index, 'a0030', 'normalizeElementOrderKeys must not mutate input')
})
