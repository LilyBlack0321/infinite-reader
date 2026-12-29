// Use an isolated loopback origin for each run. Never touch an active reader's account.
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { preview } from 'vite'
import { fileURLToPath } from 'node:url'
import { mockServices } from './mock.mjs'
import { createBridge } from './bridge.mjs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const require = createRequire(import.meta.url)
const puppeteer = require(process.env.PUPPETEER_CORE || 'puppeteer-core')
const screenshots = process.argv.includes('--screenshots') || process.argv.includes('--frames')
  ? await mkdtemp(join(tmpdir(), 'ir-screenshots-')) : null
if (screenshots) console.log('Screenshots:', screenshots)
const profile = await mkdtemp(join(tmpdir(), 'ir-browser-'))
const launch = () => puppeteer.launch({
  executablePath: process.env.CHROME_BIN || (process.platform === 'win32'
    ? join(process.env['ProgramFiles(x86)'] || process.env.ProgramFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
    : '/usr/bin/chromium'),
  userDataDir: process.argv.includes('--view') ? join(profile, 'edge') : undefined,
  headless: true, args: ['--enable-unsafe-swiftshader', '--no-first-run', '--disable-background-networking'],
})
let browser = await launch()
const mock = await mockServices()
// Keep all bridge traffic in this test process on the fixture server,
// even if the browser has not finished replacing the default WebDAV URL.
const fixtureFetch = globalThis.fetch
globalThis.fetch = (url, options) => {
  assert.equal(new URL(url).origin, new URL(mock.url).origin, 'Unexpected test request outside the local fixture')
  return fixtureFetch(url, options)
}
const fixtureBridge = createBridge({ profile, pickFolder: async () => profile })
process.env.VITE_BACKEND = 'local'
const server = await preview({
  plugins: [{ name: 'isolated-library', enforce: 'pre', configurePreviewServer(s) { s.middlewares.use(fixtureBridge) } }],
  root: fileURLToPath(new URL('..', import.meta.url)), mode: 'md3',
  build: { outDir: 'dist-md3' }, preview: { host: '127.0.0.1', port: 0, open: false },
})
const bridgeRequests = []
async function newReaderPage() {
  const tab = await browser.newPage()
  await tab.setViewport({ width: 1360, height: 900 })
  tab.setDefaultTimeout(25000)
  tab.on('pageerror', e => console.error(e.message))
  tab.on('request', request => {
    const { pathname } = new URL(request.url())
    if (pathname.startsWith('/__md3/')) bridgeRequests.push(pathname)
  })
  return tab
}
let page = await newReaderPage()
const integrations = '.shelf-dsh-btn + .shelf-integrations .shelf-integrations-toggle'
const toggle = '.shelf-integrations-pop [role=switch]'
async function checkSwitch(enabled) {
  await page.waitForSelector(integrations + '[aria-expanded="false"]', { visible: true })
  await page.waitForSelector('.shelf-upload', { visible: true })
  assert.equal(await page.$(toggle), null)
  assert.equal(await page.$eval('.shelf-controls', el => el.innerText.includes('阅读 3.0')), false)
  assert.equal(!!await page.$('.md3-tools'), enabled)
  assert.equal(await page.evaluate(() => document.body.innerText.includes('从阅读 3.0 导入')), enabled)
}
async function openIntegrations(enabled) {
  await page.click(integrations)
  await page.waitForSelector(toggle + '[aria-checked="' + enabled + '"]', { visible: true })
  assert.equal(await page.$eval(toggle, el => el.innerText.trim()), '联动阅读 3.0')
  assert.equal(await page.$eval(integrations, el => el.innerText.trim()), '扩展')
  await page.waitForSelector(toggle + ':focus')
}
async function changeSwitch(enabled) {
  await openIntegrations(!enabled)
  await page.click(toggle)
  await page.waitForSelector(toggle + '[aria-checked="' + enabled + '"]')
  await page.keyboard.press('Escape')
  await page.waitForSelector(integrations + ':focus')
  await checkSwitch(enabled)
}
const shot = name => screenshots && page.screenshot({ path: join(screenshots, 'md3-' + name + '.png') })
const wait = text => page.waitForFunction(s => document.body.innerText.includes(s), {}, text)
const click = async text => {
  await page.waitForFunction(s => [...document.querySelectorAll('button')].some(b =>
    !b.disabled && b.innerText.trim() === s && b.getClientRects().length), {}, text)
  await page.evaluate(s => [...document.querySelectorAll('button')].find(b =>
    !b.disabled && b.innerText.trim() === s && b.getClientRects().length).click(), text)
}
const input = async (selector, value) => {
  await page.focus(selector)
  await page.keyboard.down('Control')
  await page.keyboard.press('a')
  await page.keyboard.up('Control')
  await page.keyboard.press('Backspace')
  await page.type(selector, value)
  assert.ok(await page.$eval(selector, (el, value) => el.value === value, value), 'Failed to replace ' + selector)
}
const openProgress = async () => {
  await page.waitForSelector('.md3-tools.reading')
  await page.click('.md3-tools.reading button:last-child')
  await wait('打开本机位置')
}
const ready = () => page.waitForFunction(() => window.__store?.getState().current?.parsed.md3 && !window.__store.getState().loading)
const currentPages = () => page.evaluate(() => {
  const s = window.__store.getState()
  return Object.values(s.scene.visiblePages).map(i => {
    const p = s.scene.pagination.pages[i]
    return p && [p.chapter, p.start, p.end]
  })
})
const editBook = async (title, txt = true) => {
  await page.click('[data-layout] .shelf-layout button:nth-child(2)')
  await page.waitForSelector('.shelf-books .shelf-book-more')
  await page.evaluate(name => {
    const row = [...document.querySelectorAll('.shelf-books li')].find(row => row.innerText.includes(name))
    row.querySelector('.shelf-book-more').click()
  }, title)
  await page.click('.shelf-book-menu-info')
  await page.waitForSelector(txt ? '.book-info-dialog .txt-editor' : '.book-info-dialog .book-size-save')
}
const chooseCover = async () => {
  await page.evaluate(async () => {
    const c = document.createElement('canvas')
    c.width = 900; c.height = 700
    const ctx = c.getContext('2d')
    const g = ctx.createLinearGradient(0, 0, 900, 700)
    g.addColorStop(0, '#16443a'); g.addColorStop(1, '#e7b27f')
    ctx.fillStyle = g; ctx.fillRect(0, 0, c.width, c.height)
    ctx.fillStyle = '#fff'; ctx.font = '60px serif'; ctx.fillText('远山', 390, 340)
    const file = new File([await new Promise(resolve => c.toBlob(resolve))], 'cover.png', { type: 'image/png' })
    const dt = new DataTransfer()
    dt.items.add(file)
    const picker = document.querySelector('.txt-actions input')
    picker.files = dt.files
    picker.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await page.waitForSelector('.txt-cover canvas')
  await page.click('.txt-zoom input')
  const rect = await (await page.$('.txt-cover canvas')).boundingBox()
  await page.mouse.move(rect.x + 55, rect.y + 55)
  await page.mouse.down()
  await page.mouse.move(rect.x + 67, rect.y + 50, { steps: 4 })
  await page.mouse.up()
}
async function syncLocalTxt() {
  mock.phoneOff = true
  mock.authors.push('另一位作者')
  const schedule = 'select[aria-label="连续阅读时定时同步"]'
  // Capture only the configured one-minute timer so the test can tick it
  // before the independent eight-second idle timer fires.
  await page.evaluate(() => {
    const interval = window.setInterval
    window.setInterval = (callback, ms, ...args) => {
      if (ms === 60000) window.tickProgress = callback
      return interval(callback, ms, ...args)
    }
  })
  const cloudPoint = (index, pos) => ({
    name: mock.book.name, author: mock.book.author, durChapterIndex: index,
    durChapterTitle: '第' + (index + 1) + '章', durChapterPos: pos, durChapterTime: Date.UTC(2024, 0, 1),
  })
  const line = '清风吹过山谷，几只白鹭从水面飞向北方。'.repeat(3)
  const source = Array.from({ length: 8 }, (_, i) => '第' + (i + 1) + '章\n' +
    Array.from({ length: 60 }, (_, n) => ' ' + n + ' ' + line + '  ').join('\n\n')).join('\n')
  const upload = async text => {
    await page.evaluate((text, name) => {
      const data = new DataTransfer()
      data.items.add(new File([text], name + '.txt', { type: 'text/plain' }))
      window.dispatchEvent(new DragEvent('drop', { dataTransfer: data, cancelable: true }))
    }, text, mock.book.name)
    await wait('识别到 8 个章节标题')
    await click('加入书架并阅读')
    await ready()
  }
  await changeSwitch(true)
  await upload(source)
  const id = await page.evaluate(() => window.__store.getState().current.meta.id)
  assert.match(id, /^bk_txt_/)
  await openProgress()
  await click('连接 WebDAV')
  assert.equal(await page.$eval(schedule, e => e.value), '5')
  await page.select(schedule, '1')
  await page.waitForFunction(() => !!window.tickProgress)
  await shot('schedule')
  await input('input[name=url]', mock.url + '/dav/')
  await input('input[name=account]', 'demo')
  await input('input[name=password]', 'test')
  await click('测试并连接')
  await wait('查找云端进度')
  assert.equal(mock.reads + mock.writes + mock.searches, 0)
  assert.equal(await page.$eval('input[name=cloudName]', e => e.value), mock.book.name)
  await click('查找云端进度')
  await wait('找到多本同名书')
  assert.equal(mock.reads, 0)
  await click(mock.book.author)
  await wait('两端章节序号或标题不一致')
  assert.equal(mock.writes, 0)
  mock.file = null
  await click('查找云端进度')
  await wait('未找到对应的云端进度')
  assert.equal(mock.writes, 0)
  mock.authors.pop()
  await input('input[name=cloudAuthor]', '')
  mock.file = cloudPoint(1, 1188)
  await click('查找云端进度')
  await wait('核对无误，启用同步')
  await shot('local-match')
  assert.equal(mock.searches, 2)
  await click('核对无误，启用同步')
  await wait('从云端继续')
  assert.equal(mock.writes, 0)
  await click('从云端继续')
  await page.waitForFunction(() => !document.querySelector('.md3-dialog') && !window.__store.getState().loading)
  assert.ok((await currentPages()).some(p => p && p[0] === 1 && p[1] <= 1188 && p[2] >= 1188))
  await page.evaluate(() => window.__store.getState().goToToc(3))
  await wait('待同步')
  const lastRead = mock.file
  mock.file = cloudPoint(2, 0)
  mock.rev++
  await page.evaluate(() => window.tickProgress())
  await wait('进度冲突')
  assert.equal(mock.writes, 0)
  mock.file = lastRead
  mock.rev++
  await page.evaluate(() => window.tickProgress())
  await wait('已同步')
  assert.equal(mock.writes, 1)
  await page.evaluate(() => window.tickProgress())
  await page.click('.shelf-up')
  await wait('WebDAV 已连接')
  assert.equal(mock.writes, 1)
  assert.equal(mock.file.durChapterIndex, 3)
  assert.equal(mock.file.author, mock.book.author)
  assert.equal(mock.file.name, mock.book.name)
  assert.equal(Object.keys(mock.file).length, 6)
  await editBook(mock.book.name)
  await input('.txt-editor [name=title]', '本机别名')
  await click('保存修改')
  await wait('本机别名')
  mock.file = cloudPoint(4, 816)
  mock.rev++
  await page.goto(new URL('/book/' + id, page.url()).href)
  await ready()
  assert.ok((await currentPages()).some(p => p && p[0] === 4))
  mock.unavailable = true
  await page.evaluate(() => window.__store.getState().goToToc(5))
  await wait('待同步')
  await page.click('.shelf-up')
  await wait('本待同步')
  mock.unavailable = false
  await page.reload()
  await page.waitForFunction(() => document.body.innerText.includes('WebDAV 已连接'))
  await click('WebDAV 已连接')
  await wait('解除关联并取消待上传任务')
  await click('WebDAV')
  assert.equal(await page.$eval(schedule, e => e.value), '1')
  await page.select(schedule, '0')
  assert.equal(mock.file.durChapterIndex, 5)
  assert.equal(mock.writes, 2)
  await page.click('.md3-dialog .close')
  await upload(source + '\n末尾有改动。')
  await openProgress()
  await input('input[name=cloudAuthor]', mock.book.author)
  await click('查找云端进度')
  await wait('核对无误，启用同步')
  await click('核对无误，启用同步')
  await wait('已关联同一份云端进度')
  assert.equal(mock.writes, 2)
  assert.equal(mock.searches, 2)
  assert.ok(bridgeRequests.every(op => !/\/(shelf|chapter|toc|cover)$/.test(op)))
  console.log('PASS local TXT lookup, identity checks, no premature writes, bidirectional sync, rename, offline retry and duplicate guard')
  await page.goto(new URL('/book/' + id, page.url()).href)
  await ready()
  await page.evaluate(() => window.__store.getState().goToToc(6))
  await wait('待同步')
  const beforeIdle = mock.reads
  await new Promise(resolve => setTimeout(resolve, 8400))
  assert.equal(mock.writes, 2)
  assert.equal(mock.reads, beforeIdle)
  mock.phoneOff = false
  Object.assign(mock.book, mock.file)
  await openProgress()
  await click('连接手机')
  await input('input[aria-label="手机 Web 服务地址"]', mock.url)
  await click('读取书架')
  await click('本次优先局域网同步')
  await wait('断开手机')
  const beforeLan = mock.reads
  await click('接读位置')
  await wait('局域网优先 · 已关联 WebDAV')
  await click('立即同步')
  await wait('已同步')
  assert.equal(mock.phoneWrites, 1)
  assert.equal(mock.book.durChapterIndex, 6)
  assert.equal(mock.reads, beforeLan)
  assert.equal(mock.writes, 2)
  await page.click('.md3-dialog .close')
  // Model the phone's optional WebDAV upload, then turn its web service off.
  Object.assign(mock.file, Object.fromEntries(Object.keys(mock.file).map(key => [key, mock.book[key]])))
  mock.phoneOff = true
  await page.evaluate(() => window.__store.getState().goToToc(7))
  await wait('待同步')
  await page.goto('about:blank')
  for (let n = 0; n < 100 && mock.writes < 3; n++) await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(mock.writes, 3)
  assert.equal(mock.file.durChapterIndex, 7)
  console.log('PASS scheduled upload, conflict protection, no idle traffic, LAN priority and WebDAV fallback on exit')
}
async function sharedLibrary() {
  await page.evaluate(() => {
    const text = Array.from({ length: 6 }, (_, i) => '第' + (i+1) + '章\n' + '　　青山白云。'.repeat(340)).join('\n')
    const data = new DataTransfer()
    data.items.add(new File([text], '共享测试.txt', { type: 'text/plain' }))
    window.dispatchEvent(new DragEvent('drop', { dataTransfer: data, cancelable: true }))
  })
  await wait('识别到 6 个章节标题')
  await chooseCover()
  await click('加入书架并阅读')
  await ready()
  const id = await page.evaluate(() => window.__store.getState().current.meta.id)
  await page.evaluate(() => window.__store.getState().goToToc(2))
  await page.evaluate(() => window.__store.getState().placeBookmarkHere())
  await page.waitForFunction(() => window.__store.getState().bookmark)
  await page.evaluate(() => {
    window.__reader.zoomBy(1.25)
    window.__reader.setRememberBookView(true)
  })
  await page.click('.shelf-up')
  await openIntegrations(false)
  await click('数据保存目录')
  await click('选择文件夹')
  await wait('复制当前书架并启用')
  await shot('library')
  await Promise.all([page.waitForNavigation(), click('复制当前书架并启用')])
  await checkSwitch(false)
  await page.waitForFunction(() => window.__store.getState().library.length === 1)
  await editBook('共享测试')
  await page.focus('#book-thickness')
  await page.keyboard.press('End')
  await page.focus('#book-height')
  await page.keyboard.press('Home')
  await click('保存修改')
  await page.waitForSelector('.book-info-dialog', { hidden: true })
  const shelfUrl = page.url()
  await page.evaluate(id => window.__store.getState().openFromLibrary(id), id)
  await ready()
  assert.deepEqual(await page.evaluate(() => [window.__reader.rememberBookView, window.__reader.view.zoom]), [true, 1.125])
  const sharedView = page.waitForResponse(r => r.url().endsWith('/__library/update') && r.ok() &&
    JSON.parse(r.request().postData()).patch?.desktopView?.zoom === 1.6875)
  await page.evaluate(() => window.__reader.zoomBy(1.5))
  await sharedView
  await page.click('.shelf-up')
  const context = await browser.createBrowserContext()
  const other = await context.newPage()
  await other.setViewport({ width: 1360, height: 900 })
  await other.goto(new URL('/book/' + id, shelfUrl).href)
  await other.waitForFunction(() => window.__store?.getState().current?.parsed.md3 && window.__store.getState().bookmark)
  const check = await other.evaluate(() => {
    const state = window.__store.getState()
    return [state.current.meta.id, !!state.current.parsed.cover, state.bookmark.chapter, state.current.meta.bookSize,
      Object.values(state.scene.visiblePages).some(i => state.scene.pagination.pages[i]?.chapter === 2)]
  })
  assert.deepEqual(check, [id, true, 2, { thickness: 9.6, height: 17 }, true])
  assert.deepEqual(await other.evaluate(() => [window.__reader.rememberBookView, window.__reader.view.zoom]), [true, 1.6875])
  const stored = other.waitForResponse(r => r.url().endsWith('/__library/patch') && r.ok())
  await other.evaluate(() => window.__store.getState().goToToc(4))
  await stored
  await context.close()
  await page.bringToFront()
  await page.goto(new URL('/book/' + id, shelfUrl).href)
  await ready()
  assert.ok((await currentPages()).some(p => p && p[0] === 4))
  await page.click('.shelf-up')
  await editBook('共享测试')
  await page.click('.book-size-heading button')
  await click('保存修改')
  await page.waitForSelector('.book-info-dialog', { hidden: true })
  assert.deepEqual(await page.evaluate(() => window.__store.getState().library[0].bookSize), {})
  await openIntegrations(false)
  await click('数据保存目录')
  await Promise.all([page.waitForNavigation(), click('切回浏览器存储')])
  await checkSwitch(false)
  await page.goto(new URL('/book/' + id, shelfUrl).href)
  await ready()
  assert.ok((await currentPages()).some(p => p && p[0] === 2))
  assert.equal(await page.evaluate(() => window.__reader.view.zoom), 1.125)
  assert.equal(bridgeRequests.length, 0)
  console.log('PASS two isolated browser profiles share view, dimensions, cover, bookmark and progress; original library preserved')
}
async function directPhone() {
  mock.chapters.length = 8
  Object.assign(mock.book, { totalChapterNum: 8, durChapterIndex: 1, durChapterTitle: mock.chapters[1].title })
  await changeSwitch(true)
  await click('从阅读 3.0 导入')
  await input('input[aria-label="手机 Web 服务地址"]', mock.url)
  await click('读取书架')
  await click('本次优先局域网同步')
  await wait('断开手机')
  await shot('lan')
  await click('导入')
  await wait('仅局域网')
  await click('核对无误，启用同步')
  await wait('已同步')
  await click('打开本机位置')
  await ready()
  await page.evaluate(() => window.__store.getState().goToToc(4))
  await wait('待同步')
  await page.click('.shelf-up')
  await page.waitForFunction(() => !document.body.innerText.includes('本待同步'))
  assert.equal(mock.phoneWrites, 1)
  assert.equal(mock.book.durChapterIndex, 4)
  mock.book.durChapterIndex = 6
  mock.book.durChapterTitle = mock.chapters[6].title
  const id = await page.evaluate(() => window.__store.getState().library[0].id)
  await page.evaluate(id => window.__store.getState().openFromLibrary(id), id)
  await ready()
  assert.ok((await currentPages()).some(p => p && p[0] === 6))
  assert.equal(mock.reads + mock.searches + mock.writes, 0)
  console.log('PASS direct LAN phone import, upload on exit, resume from phone without WebDAV')
}
// Test the rendered paper, not just the selected radio or saved preference.
async function paperColors(format) {
  await page.waitForFunction(() => {
    const r = window.__reader
    return r.book.fullyOpen && !r.book.busy && !r.tex.pending.size && !r.tex.inflight.size
  })
  if (await page.$('.reader-dock[data-expanded="false"]')) await page.click('.dock-indicator')
  await page.waitForFunction(() => {
    const dock = document.querySelector('.reader-dock[data-expanded="true"] .dock')
    return dock && !dock.getAnimations().length && dock.getBoundingClientRect().bottom <= innerHeight
  })
  await page.click('.appearance-menu > button')
  await page.waitForFunction(() => document.querySelector('.appearance-pop')?.getAnimations().length === 0)
  const sample = () => page.evaluate(() => {
    const s = window.__reader, b = s.book
    s.renderNow()
    const gl = s.renderer.getContext()
    const rgb = (x, y) => {
      const data = new Uint8Array(4)
      const scale = s.renderer.getPixelRatio()
      gl.readPixels(Math.floor(x * scale), gl.drawingBufferHeight - 1 - Math.floor(y * scale), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, data)
      return [...data.slice(0, 3)]
    }
    const colors = []
    for (const side of [-1, 1]) {
      const margin = s.project(side * b.W * 0.64, b.H * 0.45, b.stackTop(side))
      colors.push(rgb(margin.x, margin.y))
      const board = side > 0 ? b.backBoard : b.frontBoard
      const bottom = 2 * Math.abs(board.position.x) - b.binding.joint - b.OH
      const start = s.project(side * b.W, 0, b.stackTop(side))
      const end = s.project(side * bottom, 0, b.tb)
      colors.push(rgb((start.x + end.x) / 2, (start.y + end.y) / 2))
    }
    return colors
  })
  const initial = await currentPages()
  const original = await page.evaluateHandle(() => {
    const s = window.__reader
    return { book: s.book, pagination: s.pagination, textures: Object.values(s.visiblePages).map(i => s.tex.cache.get(i)) }
  })
  const shades = {}
  for (const [id, label] of [['ivory', '象牙白'], ['sand', '沙色'], ['slate', '板岩'], ['sage', '鼠尾草'], ['burgundy', '勃艮第红']]) {
    const radio = '.appearance-pop [aria-label="衬纸"] [aria-label="' + label + '"]'
    await page.click(radio)
    await page.waitForSelector(radio + '[aria-checked="true"]')
    assert.equal(await page.evaluate(() => window.__store.getState().endpaper), id)
    shades[id] = await sample()
    if (['ivory', 'slate', 'burgundy'].includes(id)) await shot('paper-' + format + '-' + id)
  }
  await page.click('.appearance-heading button')
  await page.mouse.move(10, 10)
  await shot('paper-' + format + '-reading')
  console.log(format, JSON.stringify(shades))
  assert.deepEqual(await currentPages(), initial)
  assert.ok(await page.evaluate(before => {
    const s = window.__reader
    return s.book === before.book && s.pagination === before.pagination &&
      Object.values(s.visiblePages).every((i, n) => before.textures[n] && before.textures[n] === s.tex.cache.get(i))
  }, original), 'changing paper tint preserves the layout and the visible page textures')
  await original.dispose()
  for (const [id, colors] of Object.entries(shades)) if (id !== 'ivory') {
    colors.forEach((color, i) => assert.ok(color.some((v, c) => Math.abs(v - shades.ivory[i][c]) >= 5),
      format + ' ' + id + ' failed to tint ' + ['left page', 'left edge', 'right page', 'right edge'][i]))
  }
  return shades.burgundy
}

async function rememberView(settled) {
  const toggle = async enabled => {
    if (await page.$('.reader-dock[data-expanded="false"]')) await page.click('.dock-indicator')
    await page.waitForFunction(() => {
      const dock = document.querySelector('.reader-dock[data-expanded="true"] .dock')
      return dock && !dock.getAnimations().length && dock.getBoundingClientRect().bottom <= innerHeight
    })
    await page.click('.appearance-menu > button')
    await page.waitForFunction(() => document.querySelector('.appearance-pop')?.getAnimations().length === 0)
    const button = '.remember-book-view[role=switch]'
    assert.equal(await page.$eval(button, b => b.getAttribute('aria-checked')), String(!enabled))
    await page.click(button)
    await page.waitForSelector(button + '[aria-checked="' + enabled + '"]')
    if (enabled) {
      await page.waitForFunction(() => !document.querySelector('.remember-book-view').getAnimations({ subtree: true }).length)
      await shot('remember-view')
    }
    await page.click('.appearance-heading button')
  }
  const camera = () => page.evaluate(() => {
    const { tx, ty, tzoom } = window.__reader.view
    return [tx, ty, tzoom]
  })
  const still = () => page.waitForFunction(() => {
    const s = window.__reader, v = s.view
    return !s.viewPending && Math.abs(v.zoom - v.tzoom) < .0005 &&
      Math.abs(v.x - v.tx) < .0011 && Math.abs(v.y - v.ty) < .0011
  })
  const open = async id => {
    await page.evaluate(id => window.__store.getState().openFromLibrary(id), id)
    await settled()
    await still()
  }
  const id = await page.evaluate(() => window.__store.getState().current.meta.id)
  const fitted = [0, 0, .9]
  assert.deepEqual(await camera(), fitted)
  await page.mouse.move(72, 388)
  await page.mouse.down()
  await page.mouse.move(159, 456, { steps: 8 })
  await new Promise(resolve => setTimeout(resolve, 150))
  await page.mouse.up()
  const moved = await camera()
  assert.ok(Math.abs(moved[0]) > .1 && Math.abs(moved[1]) > .1)
  await toggle(true)
  await page.mouse.move(900, 320)
  await page.mouse.wheel({ deltaY: -120 })
  await page.waitForFunction(() => window.__reader.view.tzoom > 1)
  await still()
  const adjusted = await camera()
  assert.notDeepEqual(adjusted, moved)
  await page.evaluate(() => window.__store.getState().goToToc(3))
  await settled()
  assert.deepEqual(await camera(), adjusted)
  await page.evaluate(() => window.__reader.setOpen(false))
  await settled(false)
  await page.evaluate(() => window.__reader.setOpen(true))
  await settled()
  await still()
  assert.deepEqual(await camera(), adjusted)
  await page.click('.shelf-up')
  await open(id)
  assert.deepEqual(await camera(), adjusted)
  await page.click('.shelf-up')
  await page.evaluate(() => window.__store.getState().openSample('zh'))
  await settled()
  assert.deepEqual(await camera(), fitted)
  await page.keyboard.press('=')
  await page.waitForFunction(() => window.__reader.view.tzoom > 1)
  const epub = await camera()
  const epubId = await page.evaluate(() => window.__store.getState().current.meta.id)
  await page.click('.shelf-up')
  await open(id)
  assert.deepEqual(await camera(), adjusted)
  // Exit directly while the book is showing its back cover.
  await page.evaluate(() => window.__reader.setOpen(false, true))
  await settled(false)
  const url = new URL('/book/' + id, page.url()).href
  await browser.close()
  browser = await launch()
  page = await newReaderPage()
  await page.goto(url)
  await ready()
  await settled()
  assert.deepEqual(await camera(), adjusted)
  assert.deepEqual(await page.evaluate(() => {
    const { x, y, zoom } = window.__reader.view
    return [x, y, zoom]
  }), adjusted)
  await page.keyboard.press('0')
  await page.reload()
  await ready()
  await settled()
  assert.deepEqual(await camera(), fitted)
  await page.click('.shelf-up')
  await open(epubId)
  assert.deepEqual(await camera(), epub)
  await toggle(false)
  assert.deepEqual(await camera(), epub)
  await page.click('.shelf-up')
  await open(epubId)
  assert.deepEqual(await camera(), fitted)
  assert.equal(bridgeRequests.length, 0)
  console.log('PASS independent TXT/EPUB views, pan, wheel, cover, seek, restart, reset and opt-out', { adjusted, epub })
}

async function bookDimensions(settled) {
  const shelf = async id => {
    await page.waitForSelector('.shelf-layout')
    await page.click('.shelf-layout button:first-child')
    await page.waitForFunction(id => window.__bookshelf3d?.().books.some(b => b.id === id), {}, id)
    return page.evaluate(id => window.__bookshelf3d().books.find(b => b.id === id), id)
  }
  const reader = async () => page.evaluate(async () => {
    const s = window.__reader
    await s.pagination.indexReady
    const b = s.book
    return { h: b.H, block: Number((2 * (b.zh - b.tb)).toFixed(3)), pages: (b.before + b.N + b.after) * 2,
      layout: s.pagination.config.pageH, prefix: b.before, origin: s.pagination.chapterWindow?.first,
      expected: s.pagination.novelIndex?.bodyPages, current: window.__store.getState().current.meta.id }
  })
  const expectPaper = (r, txt) => {
    assert.ok(Math.abs(r.h * 100 - r.layout) < .01)
    if (txt) assert.equal(r.pages, (Math.ceil(r.expected / 2) + 1) * 2)
  }
  for (const txt of [true, false]) {
    if (!txt) {
      await page.evaluate(() => window.__store.getState().openSample('zh'))
      await page.waitForFunction(() => window.__store.getState().current?.meta.format === 'epub')
      await settled()
    }
    const original = await reader(), id = original.current
    expectPaper(original, txt)
    const title = await page.evaluate(() => window.__store.getState().current.meta.title)
    await page.click('.shelf-up')
    const auto = await shelf(id)
    assert.equal(auto.pages, original.pages)
    if (txt) assert.equal(auto.width, original.block)
    await editBook(title, txt)
    const change = async (key, value) => page.$eval('#book-' + key, (el, value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }, value)
    await change('thickness', 3.2)
    await change('height', 25.5)
    await shot('dimensions-' + (txt ? 'txt' : 'epub'))
    const save = async () => {
      await page.click(txt ? '.txt-save' : '.book-size-save')
      await page.waitForSelector('.book-info-dialog', { hidden: true })
    }
    await save()
    await page.reload()
    const custom = await shelf(id)
    assert.deepEqual([custom.width, custom.height], [.32, 2.55])
    const reopen = async () => {
      await page.evaluate(id => window.__store.getState().openFromLibrary(id), id)
      await settled()
      const r = await reader()
      expectPaper(r, txt)
      return r
    }
    const resized = await reopen()
    await page.waitForFunction(({ id, pages }) => window.__store.getState().library.find(b => b.id === id)?.pageCount === pages,
      {}, { id, pages: resized.pages })
    assert.equal(resized.block, .32)
    assert.equal(resized.layout, Math.round(920 * 25.5 / 22))
    await page.keyboard.press('ArrowRight')
    await settled()
    if (txt) {
      await page.evaluate(() => window.__store.getState().goToToc(12))
      await settled()
      assert.equal((await reader()).block, .32)
    }
    await shot('dimensions-reader-' + (txt ? 'txt' : 'epub'))
    await page.click('.shelf-up')
    await editBook(title, txt)
    await page.click('.book-size-heading button')
    assert.equal(await page.$$eval('.book-size-row [aria-pressed=true]', els => els.length), 2)
    await save()
    const resetBeforeOpening = await shelf(id)
    assert.deepEqual([resetBeforeOpening.width, resetBeforeOpening.height], [auto.width, auto.height])
    const restored = await reopen()
    assert.deepEqual([restored.h, restored.block, restored.pages], [original.h, original.block, original.pages])
    await page.click('.shelf-up')
    const reset = await shelf(id)
    assert.deepEqual([reset.width, reset.height], [auto.width, auto.height])
    console.log('PASS shelf and desktop dimensions, save, reload and reset', txt ? 'TXT' : 'EPUB',
      { pages: original.pages, auto: [auto.width, auto.height], custom: [custom.width, custom.height] })
  }
}

async function paperEdges(chapters) {
  await page.evaluate(n => {
    const data = new DataTransfer()
    const text = Array.from({ length: n }, (_, i) =>
      '第' + (i + 1) + '章 清晨\n' + '　　远处的青山倒映在湖里，白鹭掠过水面，带起一圈圈涟漪。\n'
        .repeat(n <= 80 && i === n - 1 ? 1 : 32)).join('\n')
    data.items.add(new File([text], '《山间行记》作者：测试.TXT', { type: 'text/plain' }))
    window.dispatchEvent(new DragEvent('drop', { dataTransfer: data, cancelable: true }))
  }, chapters)
  await wait('识别到 ' + chapters + ' 个章节标题')
  await click('加入书架并阅读')
  await ready()
  const settled = async (open = true) => {
    await page.waitForFunction(open => {
      const s = window.__reader
      return !window.__store.getState().loading && !s.interactionSuspended && s.isOpen === open && !s.book.busy &&
        !s.tex.pending.size && !s.tex.inflight.size
    }, {}, open)
  }
  const edge = (side, down, depth = .5) => page.evaluate((side, down, depth) => {
    const s = window.__reader, b = s.book
    const board = side > 0 ? b.backBoard : b.frontBoard
    const over = 2 * Math.abs(board.position.x) - b.binding.joint - b.OH - b.W
    const y = (0.5 - down) * b.H
    const inner = s.project(side * b.W, y, b.stackTop(side))
    const outer = s.project(side * (b.W + over), y, b.tb)
    return { x: inner.x + (outer.x - inner.x) * depth, y: inner.y + (outer.y - inner.y) * depth, width: Math.abs(inner.x - outer.x) }
  }, side, down, depth)
  const hover = async (side, down, depth) => {
    const pos = await edge(side, down, depth)
    await page.mouse.move(pos.x, pos.y)
    const [label, text, cursor] = await page.$eval('.paper-edge-hint', e => [
      e.hidden ? '' : e.querySelector('strong').textContent, e.querySelector('span').textContent,
      getComputedStyle(document.querySelector('.desk-canvas')).cursor,
    ])
    assert.equal(cursor, 'default', JSON.stringify(pos))
    assert.match(label, /^\d+%/, JSON.stringify(pos))
    assert.match(label, /页/)
    if (chapters > 80) assert.match(label, /章/)
    assert.ok(text.length > 0)
    return { ...pos, percent: parseInt(label, 10), folio: Number(label.match(/第\s*(\d+)\s*页/)?.[1]) }
  }
  const tag = chapters > 80 ? 'long' : 'short'
  const watchTurn = async dir => page.evaluate(dir => {
    const s = window.__reader
    const original = s.tex.cache.get(2 * s.turnedLeaves - (dir > 0 ? 0 : 1))
    const report = { frames: 0, leaves: 0, reversed: false, loading: false, blank: false, carried: false }
    const stop = window.__store.subscribe(state => { if (state.loading) report.loading = true })
    const observer = new MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes) {
        if (node instanceof Element && (node.matches('.loading') || node.querySelector('.loading'))) report.loading = true
      }
    })
    observer.observe(document.body, { childList: true, subtree: true })
    let raf
    const sample = () => {
      const sheets = s.book.flyers
      if (sheets.length) {
        if (!report.frames) {
          const face = dir > 0 ? 'uFront' : 'uBack'
          report.carried = !!original && sheets[0].mesh.uniforms[face].value === original
        }
        report.frames++
        report.leaves = Math.max(report.leaves, sheets.length)
        for (const f of sheets) {
          if (f.fromSide !== dir) report.reversed = true
          if (f.mesh.uniforms.uFront.value.image.width <= 4 || f.mesh.uniforms.uBack.value.image.width <= 4) report.blank = true
        }
      }
      raf = requestAnimationFrame(sample)
    }
    sample()
    window.endEdgeWatch = () => {
      stop()
      observer.disconnect()
      cancelAnimationFrame(raf)
      const live = s.text.visible && s.text.slots.every((slot, j) =>
        slot.page === s.pagination.pages[2 * s.turnedLeaves - 1 + j] && slot.words.length)
      return { ...report, live, saved: window.__store.getState().turned === s.turnedLeaves,
        released: !s.tex.departing.size && s.tex.cache.size <= 16 }
    }
  }, dir)
  const checkTurn = async (side, single = false) => {
    if (!single && process.argv.includes('--frames')) {
      await page.waitForFunction(() => window.__reader.book.flyers.some(f => f.age > .16))
      await shot('edge-' + tag + '-' + side + '-turn')
    }
    await settled()
    const result = await page.evaluate(() => window.endEdgeWatch())
    console.log('Edge turn', tag, side, result)
    assert.ok(result.frames >= 2 && (single ? result.leaves === 1 : result.leaves >= 2))
    assert.ok(!result.reversed && !result.loading && !result.blank)
    assert.ok(result.carried && result.live && result.saved && result.released)
  }
  await settled()
  if (process.argv.includes('--view')) return rememberView(settled)
  if (chapters > 80) {
    assert.equal(await page.evaluate(() => window.__reader.pagination.indexReady), 'worker')
  }
  const checkPreview = async preview => {
    if (chapters <= 80) return
    const visible = await page.evaluate(() => {
      const scene = window.__reader
      return Object.values(scene.visiblePages).map(i => parseInt(scene.pagination.pages[i]?.label, 10))
    })
    assert.ok(visible.includes(preview.folio), JSON.stringify({ visible, preview }))
  }
  assert.ok((await edge(1, .5)).width > (await edge(-1, .5)).width)
  await shot('edge-' + tag + '-start')
  const initial = await currentPages()
  const inner = await hover(1, .50, .2)
  const outer = await hover(1, .50, .8)
  assert.ok(outer.percent > inner.percent + 30)
  assert.deepEqual(await currentPages(), initial)
  await page.mouse.move(10, 10)
  assert.ok(await page.$eval('.paper-edge-hint', e => e.hidden))
  const press = await hover(1, .50)
  await page.mouse.down()
  const drag = await hover(1, .59)
  assert.ok(drag.percent > press.percent)
  await shot('edge-' + tag + '-preview')
  await watchTurn(1)
  await page.mouse.up()
  await checkTurn('right')
  const middle = await currentPages()
  await checkPreview(drag)
  assert.ok(middle.some(p => p?.[0] > chapters * .43 && p[0] < chapters * .8), JSON.stringify(middle))
  await shot('edge-' + tag + '-middle')
  if (process.argv.includes('--size')) return bookDimensions(settled)
  if (process.argv.includes('--paper')) {
    const selected = await paperColors('txt')
    const checkPages = async () => {
      const colors = await page.evaluate(() => {
        const s = window.__reader, b = s.book
        return [b.innerMat.color.getHexString(), ...[-1, 1].map(side => b.pageSurface(side).uniforms.uPageTint.value.getHexString())]
      })
      assert.equal(colors[0], '765863')
      assert.equal(colors[1], colors[2])
      assert.notEqual(colors[1], 'ffffff')
    }
    await page.keyboard.press('ArrowRight')
    await settled()
    await checkPages()
    await page.evaluate(() => window.__store.getState().goToToc(18))
    await settled()
    await checkPages()
    await page.reload()
    await ready()
    await settled()
    assert.equal(await page.evaluate(() => window.__store.getState().endpaper), 'burgundy')
    await checkPages()
    await page.click('.shelf-up')
    await checkSwitch(false)
    await page.evaluate(() => window.__store.getState().openSample('zh'))
    await page.waitForFunction(() => window.__store.getState().current?.meta.format === 'epub')
    await page.evaluate(() => window.__reader.goToLeaf(Math.floor(window.__reader.leafCount / 2)))
    await settled()
    const epub = await paperColors('epub')
    assert.ok(epub[0].every((v, c) => Math.abs(v - selected[0][c]) < 5))
    console.log('PASS TXT and EPUB paper colors and preference restoration')
    return
  }
  await page.evaluate(() => window.__reader.setTilt(0, false))
  await page.waitForFunction(() => window.__reader.tilt === 0)
  const nearer = await hover(-1, .35, .25)
  const farther = await hover(-1, .35, .75)
  assert.ok(nearer.percent > farther.percent)
  const pos = await hover(-1, .35)
  await watchTurn(-1)
  await page.mouse.click(pos.x, pos.y)
  await checkTurn('left')
  const earlier = await currentPages()
  await checkPreview(pos)
  assert.ok(earlier.some(p => p && p[0] < chapters * .4), JSON.stringify(earlier))
  if (chapters > 80) {
    // Force the one-sheet fallback without giving read-ahead a turn to run.
    await page.evaluate(() => {
      const s = window.__reader
      const last = s.pagination.pages.findLast(p => !p.special)
      const page = s.pagination.pages[last.index - (last.index % 2)]
      s.seekTextPage(page.index, { chapter: page.chapter, start: page.start })
    })
    await settled()
    const before = await currentPages()
    await watchTurn(1)
    await page.keyboard.press('ArrowRight')
    await checkTurn('boundary', true)
    await page.keyboard.press('ArrowLeft')
    await settled()
    assert.deepEqual(await currentPages(), before)
    // An explicit selection may supersede a silent seek before the first
    // frame, or while the original faces are still crossing the binding.
    const interrupted = await page.evaluate(async () => {
      const s = window.__reader, st = window.__store.getState
      const jump = chapter => st().seekMd3({ chapter, start: 0, edgeDirection: 1, remember: true })
      await Promise.all([jump(160), jump(215)])
      const started = s.book.busy && s.tex.departing.size > 0 &&
        s.pagination.pages[2 * s.turnedLeaves]?.chapter === 215
      await st().goToToc(216)
      return started && !s.book.busy && !s.tex.departing.size && !s.interactionSuspended &&
        Object.values(s.visiblePages).some(i => s.pagination.pages[i]?.chapter === 216)
    })
    assert.ok(interrupted)
    await page.evaluate(([chapter, start]) => window.__store.getState().seekMd3({ chapter, start, remember: true }), earlier[0])
    await settled()
    await checkPreview(pos)
  }
  const camera = () => page.evaluate(() => {
    const { tx, ty, tzoom } = window.__reader.view
    return [tx, ty, tzoom]
  })
  await page.evaluate(() => {
    window.__reader.zoomBy(1.08)
    window.__reader.nudgePx(32, -14)
  })
  const beforeBack = await camera()
  await page.mouse.move(10, 10)
  if (await page.$('.reader-dock[data-expanded="false"]')) await page.click('.dock-indicator')
  // The dock slides in from below the viewport. Wait for its actual hit area.
  await page.waitForFunction(() => {
    const dock = document.querySelector('.reader-dock[data-expanded="true"] .dock')
    return dock && !dock.getAnimations().length && dock.getBoundingClientRect().bottom <= innerHeight
  })
  await page.click('button[title="查看封底"]')
  await settled(false)
  assert.ok(await page.evaluate(() => window.__reader.book.backFacing))
  await shot('edge-' + tag + '-back')
  await page.mouse.click(680, 450)
  await settled()
  assert.deepEqual(await currentPages(), earlier)
  assert.deepEqual(await camera(), beforeBack)
  await page.keyboard.press('End')
  await settled()
  assert.ok((await currentPages()).some(p => p?.[0] === chapters - 1))
  if (chapters <= 80) assert.ok(await page.evaluate(() => window.__reader.pagination.pages.at(-1).special === 'blank'))
  assert.ok((await edge(-1, .5)).width > (await edge(1, .5)).width)
  await shot('edge-' + tag + '-end')
  const last = await currentPages()
  await page.keyboard.press('ArrowRight')
  await settled(false)
  assert.ok(await page.evaluate(() => window.__reader.book.backFacing))
  await page.keyboard.press('ArrowLeft')
  await settled()
  assert.deepEqual(await currentPages(), last)
  if (process.argv.includes('--hd')) {
    await page.setViewport({ width: 2150, height: 1380 })
    await page.waitForFunction(() => window.__reader.w === 2150)
    await page.evaluate(() => window.__reader.zoomBy(1.24))
    await page.waitForFunction(() => {
      const v = window.__reader.view
      return Math.abs(v.zoom - v.tzoom) < .001
    })
    await hover(-1, .52)
    await shot('edge-' + tag + '-hd')
    await page.mouse.move(12, 12)
  }
  await page.keyboard.press('Home')
  await settled()
  if (chapters <= 80) {
    await page.keyboard.press('ArrowLeft')
    await settled(false)
    assert.equal(await page.evaluate(() => window.__reader.book.backFacing), false)
    await page.keyboard.press('ArrowRight')
    await settled()
  }
  assert.equal(bridgeRequests.length, 0)
  console.log('PASS ' + tag + ' book edge drag, click, jumps, back cover, reopening and final page')
}

async function standalone() {
  const upload = async drop => page.evaluate(drop => {
    const data = new DataTransfer()
    // 62 larger chapters followed by groups of 80 puts chapter 1263 at
    // the exact start of a late window, the former endpaper regression.
    const text = Array.from({ length: 1400 }, (_, i) =>
      '第' + (i + 1) + '章 清晨\n' + '　　初秋的风从河面吹来，树上的叶子刚刚开始变黄。\n'.repeat(80).slice(0, i < 62 ? 1595 : 1120)).join('\n')
    data.items.add(new File([text], '《远山》作者：测试.TXT', { type: 'text/plain' }))
    if (drop) window.dispatchEvent(new DragEvent('drop', { dataTransfer: data, cancelable: true }))
    else {
      const input = document.querySelector('.shelf-controls input[type=file]')
      input.files = data.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
    }
  }, drop)
  await upload(false)
  await wait('识别到 1400 个章节标题')
  assert.equal(await page.evaluate(() => document.body.innerText.includes('无需连接手机')), false)
  assert.equal(await page.$eval('input[name=title]', e => e.value), '远山')
  await shot('txt-import')
  await chooseCover()
  await shot('txt-crop')
  await page.evaluate(() => {
    const read = Blob.prototype.arrayBuffer
    window.__novelReads = 0
    Blob.prototype.arrayBuffer = function () {
      if (this.type === 'application/vnd.infinite-reader.md3+json') window.__novelReads++
      return read.call(this)
    }
    window.__restoreBlob = () => { Blob.prototype.arrayBuffer = read }
  })
  await click('加入书架并阅读')
  await ready()
  assert.equal(await page.evaluate(() => {
    window.__restoreBlob()
    return window.__novelReads
  }), 0, 'fresh TXT opens the saved chapters directly')
  const id = await page.evaluate(() => window.__store.getState().current.meta.id)
  assert.match(id, /^bk_txt_/)
  assert.equal(await page.evaluate(() => !!window.__store.getState().current.parsed.cover), true)
  assert.equal(await page.evaluate(() => window.__store.getState().current.parsed.toc.length), 1400)
  assert.equal(await page.$('.md3-tools.reading'), null)
  await page.evaluate(() => {
    window.__reader.zoomBy(1.25)
    window.__reader.nudgePx(60, -20)
  })
  await page.waitForFunction(() => {
    const v = window.__reader.view
    return v.zoom > 1.05 && Math.abs(v.tzoom - v.zoom) < 0.0004 && Math.abs(v.x) > 0.01 &&
      Math.abs(v.tx - v.x) < 0.001 && Math.abs(v.ty - v.y) < 0.001
  })
  const camera = () => page.evaluate(() => {
    const { x, y, zoom, tx, ty, tzoom } = window.__reader.view
    return [x, y, zoom, tx, ty, tzoom, window.__reader.tilt]
  })
  const before = await camera()
  await page.evaluate(() => window.__store.getState().goToToc(1262))
  await ready()
  assert.equal(await page.evaluate(() => window.__store.getState().current.parsed.md3.first), 1261)
  assert.deepEqual(await camera(), before)
  assert.ok(await page.evaluate(() => window.__reader.book.stackTop(-1) > window.__reader.book.stackTop(1)))
  await page.evaluate(async () => { await window.__reader.pagination.foliosReady })
  const status = await page.evaluate(async () => {
    const pag = window.__reader.pagination
    return [await pag.indexReady, pag.novelIndex.complete, pag.novelIndex.target(1, 1, 0, 0)?.chapter]
  })
  assert.ok(['worker', 'memory'].includes(status[0]), JSON.stringify(status))
  assert.deepEqual(status.slice(1), [true, 1399])
  await page.waitForFunction(() => !window.__reader.tex.pending.size && !window.__reader.tex.inflight.size)
  const labels = await page.evaluate(() => {
    const scene = window.__reader
    return Object.values(scene.visiblePages).map(i => {
      const p = scene.pagination.pages[i]
      return p?.lines.length && scene.tex.cache.has(i) && p.label
    })
  })
  assert.ok(labels.every(Boolean) && labels.some(l => l.includes(' · 1/')), JSON.stringify(labels))
  const numbers = labels.map(s => parseInt(s, 10))
  assert.ok(numbers[0] > 1263 && numbers[1] === numbers[0] + 1, JSON.stringify(labels))
  assert.equal(await page.evaluate(() => /上一批|继续下一章/.test(document.body.innerText)), false)
  await shot('txt-1263')
  // Keep turning as soon as each group settles. No pause between inputs
  // should be needed to append, trim and prepend chapters on a long book.
  const sequence = await page.evaluate(async () => {
    const scene = window.__reader
    const book = scene.book, tex = scene.tex
    const first = scene.pagination.chapterWindow
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
    let loads = 0, animated = 0, retained = 0, slides = 0
    const stop = window.__store.subscribe((s, prev) => { if (s.loading && !prev.loading) loads++ })
    const visible = () => Object.values(scene.visiblePages).map(i => parseInt(scene.pagination.pages[i].label, 10))
    const start = visible()
    let ordinal = start[0], furthest = first.first
    try {
      for (const dir of [1, -1]) for (let i = 0; i < 10; i++) {
        const prior = scene.pagination
        const t = scene.turnedLeaves
        for (let j = 1; j <= 4; j++) {
          scene.performTurn(dir, 1, true)
          if (book.busy && scene.turnedLeaves === t + j * dir) animated++
        }
        const target = [2 * scene.turnedLeaves - 1, 2 * scene.turnedLeaves].map(n => tex.cache.get(n))
        while (scene.book.busy || window.__store.getState().loading) await frame()
        ordinal += dir * 8
        if (scene.book !== book || scene.tex !== tex || visible().some((p, j) => p !== ordinal + j)) {
          throw Error('Unexpected spread ' + JSON.stringify({ dir, i, ordinal, actual: visible(), loads }))
        }
        if (prior !== scene.pagination) slides++
        furthest = Math.max(furthest, scene.pagination.chapterWindow.first)
        if (Object.values(scene.visiblePages).every((n, j) => target[j] && tex.cache.get(n) === target[j])) retained++
      }
      return { loads, animated, retained, slides, trimmed: furthest > first.first, start, finish: visible() }
    } finally { stop() }
  })
  assert.equal(sequence.loads, 0)
  assert.equal(sequence.animated, 80)
  assert.equal(sequence.retained, 20)
  assert.ok(sequence.slides >= 3 && sequence.trimmed)
  assert.deepEqual(sequence.finish, sequence.start)
  assert.deepEqual(await camera(), before)
  console.log('PASS continuous chapter turns without book or visible texture replacement', sequence)
  await page.evaluate(() => window.__store.getState().placeBookmarkHere())
  await page.keyboard.press('Home')
  await ready()
  assert.ok((await currentPages()).some(p => p && p[0] === 0))
  await page.keyboard.press('End')
  await ready()
  assert.ok((await currentPages()).some(p => p && p[0] === 1399))
  await page.evaluate(() => window.__store.getState().jumpToBookmark())
  await ready()
  assert.ok(await page.evaluate(() => window.__reader.isBookmarkOnCurrentSpread()))
  assert.deepEqual(await camera(), before)
  await page.evaluate(() => window.__store.getState().removeBookmark())
  assert.ok(await page.evaluate(() => {
    const s = window.__store.getState()
    const book = s.scene.book
    s.goToToc(1263)
    return book === s.scene.book && !window.__store.getState().loading
  }))
  assert.deepEqual(await camera(), before)
  // One JS task prevents any worker replies. Even the sixth flying leaf
  // must expose text immediately on both sides, beyond the warm cache.
  const rapid = dir => page.evaluate(dir => {
    const s = window.__reader
    const from = s.turnedLeaves
    const turns = []
    for (let i = 1; i <= 6; i++) {
      s.turn(dir)
      const t = s.turnedLeaves
      turns.push(t === from + dir * i && [2 * t - 1, 2 * t].every(n => s.tex.cache.get(n)?.image.width > 4))
    }
    return turns
  }, dir)
  assert.deepEqual(await rapid(1), Array(6).fill(true))
  await page.waitForFunction(() => !window.__reader.book.busy)
  await shot('txt-rapid')
  assert.deepEqual(await rapid(-1), Array(6).fill(true))
  await page.waitForFunction(() => !window.__reader.book.busy && window.__reader.tex.cache.size <= 16)
  const cached = await page.evaluate(async () => {
    const s = window.__reader
    const jump = chapter => window.__store.getState().seekMd3({ chapter, start: 0 })
    const image = chapter => s.tex.cache.get(s.pagination.chapterFirstPage[chapter])?.image
    await jump(176)
    const original = image(176)
    await jump(710)
    await jump(176)
    const reused = original instanceof HTMLCanvasElement && image(176) === original
    await jump(710)
    s.setAnnotations([{ id: 'preview', bookId: 'test', locator: { chapter: 176, start: 1, end: 3 },
      quote: '', kind: 'highlight', color: 'yellow', createdAt: 1, updatedAt: 1 }])
    await jump(176)
    const redrawn = image(176) !== original
    s.setAnnotations([])
    return [reused, redrawn, s.tex.seekCanvases.size <= 8]
  })
  assert.deepEqual(cached, [true, true, true])
  // The latest request must win even if the first is still awaiting fonts.
  // Exercise a jump while a leaf and old rendering jobs are in flight.
  const fast = await page.evaluate(async () => {
    const s = window.__reader, { book, tex, text } = s, worker = tex.worker
    const jump = chapter => window.__store.getState().seekMd3({ chapter, start: 0 })
    s.turn(1)
    await Promise.all([jump(240), jump(989), jump(389)])
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
    await frame()
    await frame()
    const visible = Object.values(s.visiblePages)
    const live = visible.some(i => s.pagination.pages[i]?.chapter === 389)
      && text.slots.every((slot, i) => slot.page === s.pagination.pages[visible[i]])
    const span = [...text.root.querySelectorAll('span.w')].find(el => /^[一-鿿]{4,}$/.test(el.textContent))
    if (!span) throw Error('No selectable Chinese run')
    const range = document.createRange()
    range.setStart(span.firstChild, 1)
    range.setEnd(span.firstChild, 3)
    window.getSelection().addRange(range)
    const selected = text.readSelection()
    const offset = Number(span.dataset.s)
    const selection = selected?.locator.start === offset + 1 && selected.locator.end === offset + 3 &&
      selected.locator.chapter === Number(span.dataset.c) && selected.text === span.textContent.slice(1, 3)
    s.clearSelection()
    return { live, selection, reused: book === s.book && tex === s.tex && worker === s.tex.worker && text === s.text,
      interactive: !book.busy && !s.interactionSuspended && !window.__store.getState().loading }
  })
  assert.deepEqual(fast, { live: true, selection: true, reused: true, interactive: true })
  console.log('PASS rapid TXT jumps reuse the reader and preserve character selection')
  await page.evaluate(() => window.__store.getState().goToToc(1262))
  await ready()
  console.log('PASS chapter 1263 facing pages, camera and rapid turns', labels, before)
  // No idle breaks between wheel steps. Waiting for a settled frame here
  // would mask the old fallback to a full seek at every window boundary.
  const burst = await page.evaluate(async () => {
    const s = window.__reader, book = s.book, tex = s.tex
    const original = s.slideNovelWindow, wheel = s.wheelMode
    let loads = 0, movingSlides = 0, lost = 0, hiddenRebuilds = 0, maxFrame = 0, step = 0, coldFrame = 0
    const stop = window.__store.subscribe((a, b) => { if (a.loading && !b.loading) loads++ })
    const folio = () => parseInt(s.pagination.pages[2 * s.turnedLeaves - 1].label, 10)
    const start = folio()
    s.slideNovelWindow = function (next, chapters, shift) {
      const active = book.flyers.map(f => ({ f, k: f.k, age: f.age, mesh: f.mesh, sim: f.sim,
        faces: [tex.cache.get(2 * f.k), tex.cache.get(2 * f.k + 1)] }))
      const ok = original.call(this, next, chapters, shift)
      if (ok && active.length) {
        movingSlides++
        for (const { f, k, age, mesh, sim, faces } of active) {
          if (!book.flyers.includes(f) || f.k !== k + shift / 2 || f.age !== age || f.mesh !== mesh || f.sim !== sim ||
              faces.some((t, j) => !t || tex.cache.get(2 * f.k + j) !== t)) lost++
        }
      }
      return ok
    }
    let last = performance.now(), raf
    const measure = () => {
      const now = performance.now()
      if (step <= 2) coldFrame = Math.max(coldFrame, now - last)
      else maxFrame = Math.max(maxFrame, now - last)
      last = now
      raf = requestAnimationFrame(measure)
    }
    const setPage = s.text.setPage
    s.text.setPage = function (...args) {
      if (book.busy) hiddenRebuilds++
      return setPage.apply(this, args)
    }
    try {
      s.wheelMode = 'turn'
      measure()
      for (let i = 1; i <= 36; i++) {
        step = i
        s.canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true }))
        if (s.book !== book || s.tex !== tex || loads || folio() + 2 * s.keyTurns.length !== start + i * 2) {
          throw Error('Interrupted burst ' + JSON.stringify({ i, loads, start, folio: folio(), maxFrame,
            flying: book.flyers.map(f => [f.k, f.age, f.quick?.duration]) }))
        }
        await new Promise(resolve => setTimeout(resolve, 165))
      }
      while (book.busy || s.keyTurns.length) await new Promise(resolve => requestAnimationFrame(resolve))
      if (folio() !== start + 72) throw Error('Incorrect final spread after 36 wheel turns')
      const live = s.text.visible && s.text.slots.every((slot, j) =>
        slot.page === s.pagination.pages[2 * s.turnedLeaves - 1 + j] && slot.words.length)
      return { loads, movingSlides, lost, hiddenRebuilds, live, coldFrame: Math.round(coldFrame), maxFrame: Math.round(maxFrame),
        saved: window.__store.getState().turned === s.turnedLeaves }
    } finally {
      stop()
      cancelAnimationFrame(raf)
      s.slideNovelWindow = original
      s.text.setPage = setPage
      s.wheelMode = wheel
    }
  })
  assert.ok(burst.movingSlides >= 1 && burst.live && burst.saved, JSON.stringify(burst))
  assert.deepEqual([burst.loads, burst.lost, burst.hiddenRebuilds], [0, 0, 0])
  assert.deepEqual(await camera(), before)
  const [landed] = await currentPages()
  assert.ok(landed[0] > 1262)
  console.log('PASS uninterrupted wheel turns, preserved flying sheets and restored selectable text', burst)
  await page.click('.shelf-up')
  await checkSwitch(false)
  await editBook('远山')
  await shot('txt-info')
  await input('.txt-editor [name=title]', '远山修订本')
  await click('保存修改')
  await wait('远山修订本')
  await page.reload()
  await wait('远山修订本')
  await page.waitForSelector('.shelf-book-cover img')
  await upload(true)
  await wait('书架里已有相同的 TXT')
  await click('继续阅读原书')
  await ready()
  assert.equal(await page.evaluate(() => window.__reader.pagination.indexReady), 'disk')
  assert.ok((await currentPages()).some(p => p && p[0] === landed[0] && p[1] === landed[1]))
  assert.deepEqual(await page.evaluate(() => {
    const s = window.__store.getState()
    return [s.library.length, s.current.meta.id, s.current.parsed.meta.title, !!s.current.parsed.cover]
  }), [1, id, '远山修订本', true])
  assert.equal(mock.writes, 0)
  assert.equal(mock.calls.length, 0)
  console.log('PASS local TXT import, cover crop, metadata, large TOC, duplicate drop and progress restore')
  await page.click('.shelf-up')
  await checkSwitch(false)
  const [picker] = await Promise.all([page.waitForFileChooser(), page.click('.shelf-upload')])
  await picker.accept([fileURLToPath(new URL('../public/samples/zh-sample.epub', import.meta.url))])
  await page.waitForFunction(() => window.__store.getState().current?.meta.format === 'epub' && !window.__store.getState().loading)
  assert.equal(await page.$('.md3-tools'), null)
  assert.ok(await page.$('.immersive-toggle'))
  await page.click('.shelf-up')
  await checkSwitch(false)
  const pdfPage = await browser.newPage()
  await pdfPage.setContent('<h1>Local PDF</h1><p>Reading sample</p>')
  const pdf = await pdfPage.pdf()
  await pdfPage.close()
  await page.evaluate(bytes => {
    const data = new DataTransfer()
    data.items.add(new File([new Uint8Array(bytes)], 'sample.pdf', { type: 'application/pdf' }))
    window.dispatchEvent(new DragEvent('drop', { dataTransfer: data, cancelable: true }))
  }, Array.from(pdf))
  await page.waitForFunction(() => window.__store.getState().current?.meta.format === 'pdf' && !window.__store.getState().loading)
  assert.equal(await page.$('.md3-tools'), null)
  await page.click('.shelf-up')
  await checkSwitch(false)
  await page.click('.shelf-dsh-btn')
  await page.waitForSelector('.dsh-dialog[open]')
  await page.click('.dsh-dialog-close')
  await checkSwitch(false)
  assert.equal(bridgeRequests.length, 0)
  console.log('PASS EPUB picker, PDF drop and DSH dialog without phone or WebDAV requests')
}
try {
  await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/shelf?lang=zh-CN')
  await checkSwitch(false)
  await shot('shelf-default')
  await openIntegrations(false)
  await shot('integrations')
  await page.click('.shelf-theme-toggle')
  await page.waitForSelector('.shelf-theme-pop', { visible: true })
  assert.equal(await page.$(toggle), null)
  await page.keyboard.press('Escape')
  await openIntegrations(false)
  await page.mouse.click(10, 10)
  await checkSwitch(false)
  assert.equal(bridgeRequests.length, 0)
  console.log('PASS integrations menu, dismissal and no requests before opt-in')
  if (process.argv.includes('--edges')) {
    await paperEdges(process.argv.includes('--short') ? 20 : 320)
  } else if (process.argv.includes('--directory')) {
    await sharedLibrary()
  } else if (process.argv.includes('--lan')) {
    await directPhone()
  } else if (process.argv.includes('--local-sync')) {
    await syncLocalTxt()
  } else if (process.argv.includes('--txt')) {
    await standalone()
  } else {
  await changeSwitch(true)
  await page.reload()
  await checkSwitch(true)
  await shot('shelf')
  await click('从阅读 3.0 导入')
  await input('input[aria-label="手机 Web 服务地址"]', mock.url)
  const authenticate = async auth => {
    mock.auth = auth
    await click('读取书架')
    await wait('手机访问令牌')
    assert.equal(await page.$eval('.md3-dialog select', el => el.value), auth)
    assert.equal(await page.$eval('.md3-dialog input[type=password]', el => el.value), '')
    await shot('auth-' + auth)
    await input('.md3-dialog input[type=password]', mock.token)
    await click('读取书架')
    await wait('找到 1 本本地 TXT')
    assert.equal(await page.evaluate(token => JSON.stringify(localStorage).includes(token), mock.token), false)
  }
  await authenticate('legado')
  mock.fail = 4
  mock.delay = i => i < 24 ? (4 - i % 4) * 12 : 0
  await click('导入')
  await wait('模拟断线')
  mock.fail = -1
  mock.overload = 982
  await click('继续导入')
  await page.waitForFunction(() => document.body.innerText.includes('可以关闭手机'), { timeout: 90000 })
  assert.equal(mock.calls.filter(x => x === 0).length, 1)
  assert.equal(mock.calls.filter(x => x === 982).length, 2)
  assert.ok(mock.peakReads > 1 && mock.peakReads <= 4)
  mock.delay = () => 0
  assert.equal(mock.covers, 1)
  assert.ok(await page.evaluate(() => window.__store.getState().library.some(b => b.coverDataUrl?.startsWith('data:image/png;'))))
  console.log('Imported', mock.calls.length, 'requests with resume, peak parallel reads', mock.peakReads)
  mock.phoneOff = true
  await click('连接 WebDAV')
  await input('input[name=url]', mock.url + '/dav/')
  await input('input[name=account]', 'demo')
  await input('input[name=password]', 'test')
  await click('测试并连接')
  await wait('核对无误，启用同步')
  await shot('verify')
  await click('核对无误，启用同步')
  await wait('已同步')
  const start = Date.now()
  await click('打开本机位置')
  await ready()
  assert.ok(await page.evaluate(() => window.__store.getState().current.parsed.md3.novel.parts
    .every((p, i) => i === p.index && p.body.trimStart().startsWith(i + ' / 0'))))
  const pages = await currentPages()
  const { durChapterIndex, durChapterPos } = mock.book
  const containsInitialPoint = p => p && p[0] === durChapterIndex && p[1] <= durChapterPos && p[2] >= durChapterPos
  assert.ok(pages.some(containsInitialPoint))
  console.log('Opened', pages, Date.now() - start, 'ms, JS heap MB', Math.round((await page.metrics()).JSHeapUsedSize / 1048576))
  await shot('reader')
  assert.equal(mock.writes, 0)
  const immersive = () => page.waitForSelector('.app[data-immersive] .immersive-exit')
  const controls = () => page.waitForSelector('.reader-dock[data-expanded="true"] .immersive-toggle', { visible: true })
  if (await page.$('.reader-dock[data-expanded="false"]')) await page.click('.dock-indicator')
  await controls()
  await page.click('.immersive-toggle')
  await immersive()
  await page.waitForSelector('.immersive-hint', { hidden: true })
  assert.equal(await page.$('.shelf-up, .md3-tools, .agent-launcher, .dock-indicator, .reader-dock'), null)
  assert.equal(await page.$eval('.immersive-exit', b => getComputedStyle(b).opacity), '0')
  await shot('immersive')
  await page.keyboard.press('Escape')
  await controls()
  await page.keyboard.press('i')
  await immersive()
  await page.mouse.click(680, 892)
  await controls()
  assert.deepEqual(await currentPages(), pages)
  await page.click('.appearance-menu > button')
  await page.waitForSelector('.type-options', { visible: true })
  const checkLayout = (size, line, gap) => page.waitForFunction((size, line, gap) => {
    const config = window.__reader.pagination.config
    return config.fontSize === size && config.lineHeight === line && config.paragraphGap === gap
  }, {}, size, line, gap)
  const larger = () => page.click('[data-type="fontSize"] button:last-child')
  await larger()
  await checkLayout(23, 1.5, 0)
  await page.click('[data-type="lineHeight"] button:last-child')
  await page.click('[data-type="paragraphGap"] button:last-child')
  await checkLayout(23, 1.6, 1)
  assert.ok((await currentPages()).some(containsInitialPoint))
  await page.click('.type-heading button')
  await checkLayout(22, 1.5, 0)
  assert.deepEqual(await currentPages(), pages)
  await larger()
  await page.click('[data-wheel="turn"]')
  await checkLayout(23, 1.5, 0)
  await shot('appearance')
  await page.click('.appearance-heading button')
  await page.mouse.move(680, 450)
  assert.equal(mock.writes, 0)
  assert.ok((await page.$eval('.md3-tools.reading', b => b.innerText)).includes('已同步'))
  console.log('PASS text layout, reset and stable MD3 offsets')
  await page.keyboard.press('i')
  await immersive()
  const beforeTurn = await page.evaluate(() => window.__store.getState().turned)
  const beforeZoom = await page.evaluate(() => window.__reader.view.zoom)
  await page.keyboard.down('Control')
  await page.mouse.wheel({ deltaY: -100 })
  await page.keyboard.up('Control')
  await page.waitForFunction(z => window.__reader.view.zoom > z * 1.05, {}, beforeZoom)
  assert.equal(await page.evaluate(() => window.__store.getState().turned), beforeTurn)
  await page.keyboard.press('0')
  await page.mouse.wheel({ deltaY: 100 })
  await page.waitForFunction(before => window.__store.getState().turned === before + 1, {}, beforeTurn)
  await page.mouse.wheel({ deltaY: -100 })
  await page.waitForFunction(before => window.__store.getState().turned === before, {}, beforeTurn)
  console.log('PASS immersive wheel forward/back and Ctrl+wheel zoom')
  await page.keyboard.press('ArrowRight')
  await page.waitForFunction(before => window.__store.getState().turned !== before, {}, beforeTurn)
  await page.keyboard.press('i')
  await controls()
  await page.waitForFunction(() => document.body.innerText.includes('待同步'))
  console.log('PASS immersive controls, Escape, bottom click and keyboard page turn')
  await page.click('.shelf-up')
  await page.waitForFunction(() => document.body.innerText.includes('WebDAV 已连接'))
  assert.equal(mock.writes, 1)
  console.log('After turn', mock.file.durChapterIndex, mock.file.durChapterPos)
  const id = await page.evaluate(() => window.__store.getState().library.find(b => b.md3Url).id)
  await editBook(mock.book.name)
  await input('.txt-editor [name=title]', '本机显示名')
  await chooseCover()
  await click('保存修改')
  await wait('本机显示名')
  mock.file = { ...mock.file, durChapterIndex: 932, durChapterTitle: '模拟章节 932', durChapterPos: 1234 }
  mock.rev++
  await page.goto(new URL('/book/' + id, page.url()).href)
  await ready()
  await checkLayout(23, 1.5, 0)
  assert.equal(await page.evaluate(() => window.__reader.wheelMode), 'turn')
  assert.ok((await currentPages()).some(p => p && p[0] === 932 && p[1] <= 1234 && p[2] >= 1234))
  assert.equal(mock.writes, 1)
  console.log('Phone off, read updated progress')
  await page.evaluate(() => window.__store.getState().goToToc(990))
  await ready()
  assert.ok((await currentPages()).some(p => p && p[0] === 990))
  mock.unavailable = true
  await openProgress()
  await wait('503')
  await page.keyboard.press('i')
  assert.equal(await page.$('.immersive-exit'), null)
  assert.equal(mock.writes, 1)
  mock.unavailable = false
  mock.file = { ...mock.file, durChapterIndex: 950, durChapterTitle: '模拟章节 950' }
  mock.rev++
  await click('立即同步')
  await wait('进度冲突')
  assert.equal(mock.writes, 1)
  console.log('PASS competing positions do not overwrite')
  await click('从云端继续')
  await page.waitForFunction(() => !document.querySelector('.md3-dialog') && !window.__store.getState().loading)
  assert.ok((await currentPages()).some(p => p && p[0] === 950))
  mock.unavailable = true
  const { last, next, turned } = await page.evaluate(() => {
    const s = window.__store.getState()
    const { last } = s.current.parsed.md3
    const end = s.scene.pagination.pages.findLast(p => !p.special)
    const turned = Math.floor(end.index / 2)
    s.scene.goToLeaf(turned)
    return { last, next: end.index % 2 ? [last, end.start] : [last + 1, 0], turned }
  })
  await page.waitForFunction(t => !window.__reader.book.busy && window.__store.getState().turned === t, {}, turned)
  const preceding = await currentPages()
  await page.keyboard.press('i')
  await immersive()
  await page.keyboard.press('ArrowRight')
  await page.waitForFunction(index => !window.__store.getState().loading && !window.__reader.book.busy &&
    window.__store.getState().current?.parsed.md3.last > index, {}, last)
  const following = await currentPages()
  assert.deepEqual(following[0].slice(0, 2), next)
  assert.equal(following[1][0], last + 1)
  await page.keyboard.press('ArrowLeft')
  await page.waitForFunction(() => !window.__reader.interactionSuspended && !window.__reader.book.busy && !window.__store.getState().loading)
  assert.deepEqual(await currentPages(), preceding)
  await page.keyboard.press('ArrowRight')
  await page.waitForFunction(() => !window.__reader.interactionSuspended && !window.__reader.book.busy && !window.__store.getState().loading)
  assert.deepEqual(await currentPages(), following)
  assert.ok(await page.$('.immersive-exit'))
  await page.keyboard.press('Escape')
  await controls()
  console.log('PASS keyboard boundary forward/back', preceding, '→', following)
  await page.click('.shelf-up')
  await wait('本待同步')
  await page.reload()
  await wait('本待同步')
  assert.equal(mock.writes, 1)
  await changeSwitch(false)
  const pausedAt = bridgeRequests.length
  mock.unavailable = false
  await page.reload()
  await checkSwitch(false)
  await page.goto(new URL('/book/' + id, page.url()).href)
  await ready()
  assert.equal(await page.$('.md3-tools'), null)
  // Fresh pagination can put the same passage on the other side.
  assert.ok((await currentPages()).some(p => p && p[0] === next[0] && p[1] === next[1]))
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  const pausedTurn = await page.evaluate(() => window.__store.getState().turned)
  await page.keyboard.press('ArrowRight')
  await page.waitForFunction(t => window.__store.getState().turned === t + 1, {}, pausedTurn)
  const localPoint = (await currentPages())[0]
  assert.ok(localPoint[0] > next[0] || localPoint[1] > next[1])
  await page.reload()
  await ready()
  assert.ok((await currentPages()).some(p => p && p[0] === localPoint[0] && p[1] === localPoint[1]))
  await page.click('.shelf-up')
  await checkSwitch(false)
  assert.equal(bridgeRequests.length, pausedAt)
  assert.equal(mock.writes, 1)
  await changeSwitch(true)
  console.log('PASS preference survives reload, linked book remains readable while sync is paused')
  await page.waitForFunction(() => !!window.__store?.getState().library.find(b => b.md3Url))
  await page.waitForFunction(() => document.body.innerText.includes('WebDAV 已连接'))
  await page.goto(new URL('/book/' + id, page.url()).href)
  await ready()
  assert.equal(mock.file.durChapterIndex, localPoint[0])
  assert.equal(mock.file.durChapterPos, localPoint[1])
  assert.equal(mock.writes, 2)
  console.log('PASS offline recovery and persisted write')
  await page.click('.shelf-up')
  mock.phoneOff = false
  mock.auth = null
  mock.chapters.push({ index: 1000, title: '新增章节', start: 20000000, end: 20020000 })
  const beforeUpdate = mock.calls.length
  await click('从阅读 3.0 导入')
  await click('读取书架')
  await page.waitForSelector('.md3-check input')
  await page.click('.md3-check input')
  mock.edited = 0
  await click('核对并更新')
  await wait('同名书的正文不同')
  assert.deepEqual(mock.calls.slice(beforeUpdate), [0])
  mock.edited = -1
  await page.click('.md3-check input')
  await click('更新章节')
  await wait('可以关闭手机')
  assert.deepEqual(mock.calls.slice(beforeUpdate), [0, 999, 1000])
  assert.equal(await page.evaluate(() => window.__store.getState().library.find(b => b.md3Url).chapterCount), 1001)
  console.log('PASS incremental import')
  await wait('解除关联并取消待上传任务')
  await wait('已同步')
  await page.click('.md3-dialog .close')
  await page.waitForSelector('.md3-dialog', { hidden: true })
  const originalUrl = mock.book.bookUrl
  const readingCopy = () => page.evaluate(id => window.__store.getState().library.find(b => b.id === id)?.md3Url, id)
  mock.book.bookUrl = 'content://max/books/共享%2B.txt'
  mock.edited = 1
  await click('从阅读 3.0 导入')
  await authenticate('bearer')
  await click('核对并更新')
  await wait('同名书的正文不同')
  assert.equal(await readingCopy(), originalUrl)
  mock.edited = -1
  await click('继续导入')
  await page.waitForFunction(() => document.body.innerText.includes('可以关闭手机'), { timeout: 90000 })
  await wait('已同步')
  assert.equal(await readingCopy(), mock.book.bookUrl)
  assert.equal(await page.evaluate(() => window.__store.getState().library.find(b => b.md3Url).title), '本机显示名')
  assert.ok(await page.evaluate(() => window.__store.getState().library.find(b => b.md3Url).coverDataUrl.startsWith('data:image/jpeg;')))
  assert.equal(mock.writes, 2)
  console.log('PASS LegadoTeam and Max authentication, cross-app verification and preserved book ID')
  await page.click('.md3-dialog .close')
  mock.phoneOff = true
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })
  await checkSwitch(true)
  await shot('shelf-narrow')
  await openIntegrations(true)
  await shot('integrations-narrow')
  const panel = await (await page.$('.shelf-integrations-pop')).boundingBox()
  assert.ok(panel.x >= 0 && panel.x + panel.width <= 390)
  await page.keyboard.press('Escape')
  await page.goto(new URL('/book/' + id, page.url()).href)
  await ready()
  await page.waitForSelector('.phone-folio')
  await page.tap('.phone-folio')
  await page.waitForSelector('.phone-controls[data-open="true"] .immersive-toggle', { visible: true })
  await shot('phone-controls')
  await page.tap('.immersive-toggle')
  await immersive()
  assert.equal(await page.$('.phone-controls, .agent-launcher, .md3-tools'), null)
  await page.touchscreen.tap(195, 422)
  await page.waitForSelector('.phone-controls[data-open="true"]')
  console.log('PASS phone tap exits immersive reading')
  await checkLayout(20, 1.8, 0)
  await page.tap('.phone-bottom nav button:last-child')
  await page.waitForSelector('.phone-settings .phone-type-size')
  await page.tap('.phone-type-size button:last-child')
  await checkLayout(21, 1.8, 0)
  await shot('phone-layout')
  console.log('PASS separate phone typography')
  }
} catch (error) {
  console.error(await page.evaluate(() => window.__reader?.view))
  console.error((await page.evaluate(() => document.body.innerText)).slice(-850))
  await shot('error')
  throw error
} finally {
  mock.close()
  await browser.close()
  await server.close()
  fixtureBridge.close()
  globalThis.fetch = fixtureFetch
  await rm(profile, { recursive: true, force: true })
}
