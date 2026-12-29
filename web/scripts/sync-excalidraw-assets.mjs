// Copy only the Excalidraw fonts needed for handwritten Chinese/English rendering and UI
// into web/public/excalidraw-assets/fonts/ so exportToCanvas and the editor never fetch from esm.sh.
import fs from 'node:fs'
import path from 'node:path'

const webRoot = path.resolve(import.meta.dirname, '..')
const pkgRoot = path.join(webRoot, 'node_modules/@excalidraw/excalidraw')
const outRoot = path.join(webRoot, 'public/excalidraw-assets')
const FONT_DIRS = ['Excalifont', 'Xiaolai', 'Assistant', 'Nunito', 'Liberation']
const ASSET_TAG = 'r1'

if (!fs.existsSync(pkgRoot)) {
  console.warn('[sync-excalidraw-assets] @excalidraw/excalidraw not installed yet; skipping.')
  process.exit(0)
}

const pkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'))
const versionMarker = `${pkg.version}-${ASSET_TAG}`
const versionFile = path.join(outRoot, '.version')
if (fs.existsSync(versionFile) && fs.readFileSync(versionFile, 'utf8').trim() === versionMarker) {
  process.exit(0)
}

fs.rmSync(outRoot, { recursive: true, force: true })
fs.mkdirSync(path.join(outRoot, 'fonts'), { recursive: true })

for (const dir of FONT_DIRS) {
  const src = path.join(pkgRoot, 'dist/prod/fonts', dir)
  if (fs.existsSync(src)) {
    fs.cpSync(src, path.join(outRoot, 'fonts', dir), { recursive: true })
  }
}

fs.writeFileSync(versionFile, `${versionMarker}\n`)
console.log(`[sync-excalidraw-assets] synced @excalidraw/excalidraw@${versionMarker} fonts into web/public/excalidraw-assets/fonts/`)
