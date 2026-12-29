import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { build, preview } from 'vite'
import messages from '../../shared/messages.json' with { type: 'json' }

// Node 22.12 runs this launcher without a TypeScript loader.
const language = /^zh\b/i.test(Intl.DateTimeFormat().resolvedOptions().locale) ? 0 : 1
const t = (key, value) => messages[key][language].replace('{0}', () => value)

process.env.VITE_BACKEND = 'local'
const host = '127.0.0.1'
const port = 5183
const shelf = '/shelf'
const url = 'http://' + host + ':' + port + shelf
const autoOpen = !process.argv.includes('--no-open') && process.env.BROWSER !== 'none'
const outDir = 'dist-md3'
const index = outDir + '/index.html'

async function buildIfNeeded() {
  const last = existsSync(index) ? statSync(index).mtimeMs : 0
  function newer(path) {
    const info = statSync(path)
    return info.mtimeMs > last || (info.isDirectory() && readdirSync(path).some(name => newer(path + '/' + name)))
  }
  if (!last || ['src', '../shared', 'vite.config.ts', 'index.html', 'package-lock.json', 'local'].some(newer)) {
    await build({ mode: 'md3', build: { outDir }, logLevel: 'warn' })
  }
}

// Only reopen this build. Never follow a redirect or probe the user's WebDAV session.
async function sameReader() {
  try {
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30000) })
    if (!response.ok || !response.headers.get('content-type')?.startsWith('text/html')) return false
    const html = await response.text()
    const local = readFileSync(index, 'utf8')
    const title = local.match(/<title>[^<]+<\/title>/)?.[0]
    const script = local.match(/src="\/assets\/main-[\w-]+\.js"/)?.[0]
    return !!title && !!script && html.includes(title) && html.includes(script)
  } catch {
    return false
  }
}

function reopen() {
  const [command, ...args] = process.platform === 'win32'
    ? ['rundll32.exe', 'url.dll,FileProtocolHandler', url]
    : [process.platform === 'darwin' ? 'open' : 'xdg-open', url]
  const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true })
  child.once('error', () => console.warn(t('请在浏览器打开 {0}', url)))
  child.unref()
}

async function start() {
  // Bind the fixed origin before building. Two quick launches must never
  // clear the same output directory or start a second synchronization session.
  const ready = Promise.withResolvers()
  let server
  try {
    server = await preview({
      mode: 'md3',
      build: { outDir },
      preview: { host, port, strictPort: true, cors: false, open: autoOpen ? shelf : false },
      plugins: [{
        name: 'reader-wait-for-build',
        configurePreviewServer({ middlewares }) {
          middlewares.use((_req, res, next) => {
            ready.promise.then(ok => ok ? next() : res.writeHead(503).end())
          })
        },
      }],
    })
  } catch (err) {
    if (err.code !== 'EADDRINUSE' && err.message !== 'Port ' + port + ' is already in use') throw err
    if (!await sameReader()) {
      console.error(t('端口 {0} 已被占用，无法确认是否为当前阅读器。请检查后重试。', port))
      process.exitCode = 1
      return
    }
    console.log(t('本地书架正在运行，继续使用 {0}', url))
    if (autoOpen) reopen()
    return
  }

  try {
    await buildIfNeeded()
    ready.resolve(true)
  } catch (err) {
    ready.resolve(false)
    await server.close()
    throw err
  }
  server.httpServer.on('error', err => console.error(err.message))
  console.log(t('阅读 3.0') + ' · ' + url + '\n' + t('请保留此窗口。按 Ctrl+C 停止服务并清除会话密码。'))
}

await start()
