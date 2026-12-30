import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import * as esbuild from 'esbuild'

const root = import.meta.dirname
const libDir = path.join(root, 'lib')
fs.mkdirSync(libDir, { recursive: true })

// 1. Emit TypeScript declarations for Host and Client faces.
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const tsc = path.join(root, 'node_modules/.bin/tsc')
if (fs.existsSync(tsc)) {
  execFileSync(tsc, ['-p', 'tsconfig.json', '--emitDeclarationOnly'], { cwd: root, stdio: 'inherit' })
  execFileSync(tsc, ['-p', 'tsconfig.client.json', '--emitDeclarationOnly'], { cwd: root, stdio: 'inherit' })
}

// 2. Build Host ESM bundle (lib/index.js). Externalize Node builtins and DSH/Cordis peers.
await esbuild.build({
  entryPoints: [path.join(root, 'src/index.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile: path.join(libDir, 'index.js'),
  sourcemap: true,
  define: {
    __IR_PLUGIN_VERSION__: JSON.stringify(String(pkg.version)),
  },
  external: [
    'node:*',
    '@deepseek-ai/cordis',
    '@deepseek-ai/schemastery',
    '@deepseek-ai/dsh-authorization',
    '@deepseek-ai/dsh-credentials',
    '@deepseek-ai/dsh-error',
    '@deepseek-ai/dsh-host-webserver',
    '@deepseek-ai/dsh-tools',
  ],
})

// 3. Build Client lazy CJS factory bundle (lib/client.js) matching DSH's __ModuleLoader__ contract.
const panelCss = fs.readFileSync(path.join(root, 'src/client/panel.css'), 'utf8')
const clientResult = await esbuild.build({
  entryPoints: [path.join(root, 'src/client/index.tsx')],
  bundle: true,
  platform: 'browser',
  format: 'cjs',
  target: 'es2022',
  jsx: 'automatic',
  write: false,
  minify: true,
  external: [
    'react',
    'react/jsx-runtime',
    'react-dom',
    'react-dom/client',
    '@deepseek-ai/cordis',
    'zod',
    '@tanstack/react-virtual',
    '@deepseek-ai/dsh-client-store',
    '@deepseek-ai/dsh-client-ui-slots',
    '@deepseek-ai/dsh-client-ui-primitives',
    '@deepseek-ai/dsh-client-ui-dockkit',
  ],
  define: {
    'process.env.NODE_ENV': JSON.stringify('production'),
    __IR_PLUGIN_VERSION__: JSON.stringify(String(pkg.version)),
  },
  plugins: [
    {
      name: 'dsh-css-meta',
      setup(build) {
        build.onLoad({ filter: /\.css$/ }, () => ({ contents: 'export {};', loader: 'js' }))
      },
    },
  ],
})

const jsCode = clientResult.outputFiles[0].text
const wrapped = [
  `window.__ModuleLoader__.load({ id: ${JSON.stringify(pkg.name)}, factory: (require) => {`,
  'var module = { exports: {} }; var exports = module.exports;',
  jsCode,
  'return module.exports; },',
  `meta: () => ({ stylesheets: { "src/client/panel.css": { text: () => ${JSON.stringify(panelCss)} } } })`,
  '});',
].join('\n')

fs.writeFileSync(path.join(libDir, 'client.js'), wrapped, 'utf8')
console.log(`Built ${pkg.name}: lib/index.js and lib/client.js (${Buffer.byteLength(wrapped, 'utf8')} bytes)`)
