import { createHash, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'

// Keep the launcher profile outside the repository and separate for each checkout.
export function profileDirectory() {
  const project = createHash('sha256').update(process.cwd()).digest('hex').slice(0, 20)
  return join(process.env.LOCALAPPDATA || process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'InfiniteReader', project)
}

export async function loadFile(path) {
  try { return await readFile(path, 'utf8') }
  catch (err) { if (err.code !== 'ENOENT') throw err }
}

export async function saveFile(profile, name, data) {
  await mkdir(profile, { recursive: true, mode: 0o700 })
  const dest = join(profile, name)
  if (data === null) return rm(dest, { force: true })
  const tmp = join(profile, randomUUID() + '.tmp')
  try {
    await writeFile(tmp, data, { mode: 0o600, flag: 'wx' })
    await rename(tmp, dest)
  } finally { await rm(tmp, { force: true }) }
}

function run(executable, args, input = '') {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    let output = ''
    child.stdout.setEncoding('utf8').on('data', part => { output += part })
    child.once('error', reject)
    child.stdin.on('error', reject)
    child.on('close', code => code === 0 ? resolve(output.trim()) : reject(Error('系统操作未完成')))
    child.stdin.end(input)
  })
}

const powershell = (script, input) => run(join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
  ['-NoProfile', '-NonInteractive', '-STA', '-Command', "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); " + script], input)

// Only a native selection can grant a directory. Never accept a filesystem
// path or a shell expression from the browser.
export async function pickFolder() {
  try {
    if (process.platform === 'win32') return await powershell(
      'Add-Type -AssemblyName System.Windows.Forms; $d=New-Object System.Windows.Forms.FolderBrowserDialog; ' +
      '$d.Description="Infinite Reader"; $owner=New-Object System.Windows.Forms.Form; $owner.TopMost=$true; ' +
      'try { if ($d.ShowDialog($owner) -eq "OK") { [Console]::Write($d.SelectedPath) } } finally { $d.Dispose(); $owner.Dispose() }')
    if (process.platform === 'darwin') return await run('osascript', ['-e', 'POSIX path of (choose folder with prompt "Infinite Reader")'])
    return await run('zenity', ['--file-selection', '--directory', '--title=Infinite Reader'])
  } catch { throw Error('未选择目录或系统选择器不可用') }
}

// DPAPI is scoped to the signed-in Windows user. Pass only via stdin, never
// in process arguments, a Vite environment variable or the shared library.
async function protect(bytes, decrypt) {
  if (process.platform !== 'win32') throw Error('此系统暂不支持记住应用密码')
  try {
    const result = await powershell('Add-Type -AssemblyName System.Security; ' +
      '$data=[Convert]::FromBase64String([Console]::In.ReadToEnd()); ' +
      '$out=[Security.Cryptography.ProtectedData]::' + (decrypt ? 'Unprotect' : 'Protect') +
      '($data,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Write([Convert]::ToBase64String($out))',
    bytes.toString('base64'))
    if (!result) throw Error()
    return Buffer.from(result, 'base64')
  } catch { throw Error('无法使用 Windows 账户保护应用密码，请重新连接或取消记住密码') }
}

const secret = 'webdav.dpapi'
export async function rememberAccount(profile, data) {
  if (!profile) throw Error('请使用本机启动器')
  await saveFile(profile, secret, data ? (await protect(Buffer.from(JSON.stringify(data)), false)).toString('base64') : null)
}

export async function savedAccount(profile) {
  if (!profile || process.platform !== 'win32') return
  const text = await loadFile(join(profile, secret))
  if (text) return JSON.parse((await protect(Buffer.from(text, 'base64'), true)).toString('utf8'))
}
