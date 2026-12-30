import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const args = process.argv.slice(2)

function readArg(flag, fallback = '') {
  const idx = args.indexOf(flag)
  if (idx >= 0 && idx + 1 < args.length) return args[idx + 1]
  return fallback
}

const explicitOutDir = readArg('--out-dir', '')
const outDir = explicitOutDir
  ? path.resolve(process.cwd(), explicitOutDir)
  : path.resolve(root, '../web/dist/downloads')
const baseUrl = readArg('--base-url', 'https://ereader.space').replace(/\/+$/, '')
const commit = readArg('--commit', process.env.GITHUB_SHA || '').slice(0, 12)
const notes = readArg('--notes', '').trim().slice(0, 1000)

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const version = String(pkg.version || '').trim()
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
  throw new Error(`Invalid package version: ${JSON.stringify(version)}`)
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ir-dsh-pack-'))
try {
  const packOut = execFileSync('npm', ['pack', '--pack-destination', tmpDir], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const tarballName = packOut.trim().split(/\r?\n/).filter(Boolean).at(-1)
  if (!tarballName) throw new Error('npm pack did not output a tarball filename.')
  const srcTarball = path.join(tmpDir, tarballName)
  const buf = fs.readFileSync(srcTarball)
  const sha512 = `sha512-${createHash('sha512').update(buf).digest('base64')}`

  fs.mkdirSync(outDir, { recursive: true })
  const stableName = 'dsh-plugin-infinite-reader.tgz'
  const versionedName = `dsh-plugin-infinite-reader-${version}.tgz`
  fs.writeFileSync(path.join(outDir, stableName), buf)
  fs.writeFileSync(path.join(outDir, versionedName), buf)

  const manifest = {
    name: String(pkg.name || 'dsh-plugin-infinite-reader'),
    version,
    url: `${baseUrl}/downloads/${versionedName}`,
    latestUrl: `${baseUrl}/downloads/${stableName}`,
    sha512,
    publishedAt: new Date().toISOString(),
    ...(commit ? { commit } : {}),
    ...(notes ? { notes } : {}),
  }
  fs.writeFileSync(path.join(outDir, 'dsh-plugin-latest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  console.log(`Packed ${manifest.name}@${version} -> ${outDir} (${buf.byteLength} bytes, ${versionedName})`)
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true })
}
