<p align="center">
  <img src="./web/public/favicon.svg" width="68" height="68" alt="Infinite Reader icon" />
</p>

<h1 align="center">Infinite Reader</h1>

<p align="center">
  A calm, physical 3D reader for <strong>EPUB &amp; PDF</strong> in your browser — with a 3D wooden bookshelf, realistic page physics, standalone reading notebooks, an AI reading companion, mind maps, chapter slides &amp; podcasts, desk canvas cards, and 3D reading maps.
</p>

<p align="center">
  <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="https://ereader.space/shelf"><img src="https://img.shields.io/badge/Live_Demo-ereader.space-c89c54?style=flat-square&logoColor=white" alt="Live Demo" /></a>
  <a href="https://github.com/dracohu2025-cloud/infinite-reader/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/dracohu2025-cloud/infinite-reader/ci.yml?branch=main&style=flat-square&label=CI" alt="CI Status" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-Apache--2.0-516d59?style=flat-square" alt="Apache-2.0 License" /></a>
  <img src="https://img.shields.io/badge/Node.js-22.12%2B-3c3730?style=flat-square" alt="Node.js 22.12+" />
  <a href="https://github.com/dracohu2025-cloud/infinite-reader/discussions"><img src="https://img.shields.io/badge/Community-Discussions-4d5d6e?style=flat-square" alt="GitHub Discussions" /></a>
</p>

<p align="center">
  <a href="https://ereader.space/shelf">Try online</a> ·
  <a href="#quick-start-local-mode">Quick start</a> ·
  <a href="#self-hosting">Self-host</a> ·
  <a href="#dsh-plugin">DSH plugin</a> ·
  <a href="./CONTRIBUTING.md">Contributing</a>
</p>

<p align="center">
  <img src="./docs/assets/hero-en.webp" alt="Infinite Reader 3D workspace on a walnut desk: open Silk Road book with a physical bookmark, inline Markdown note, amber highlight, teal location pins, synced 3D terrain reading globe on the left, and an Excalidraw hand-drawn timeline paper card on the right" width="96%" />
</p>

---

## Why Infinite Reader?

Digital reading rarely feels like settling down with a real book. Infinite Reader pairs WebGL/Three.js paper physics with modern research tools — keeping everything serene when you just want to read, and close at hand when you want to think deeply.

- **3D bookshelf cabinet** — Switch between **3D Bookshelf**, Spacious, and Compact layouts. The WebGL/Three.js wooden cabinet matches all 5 desk themes (walnut, ash, ink, sage-green baize, and limestone) with curved hardcover spines, thickness scaled to estimated page count, palettes sampled from book covers, spring pull-out animations on hover/select, and optional Douban rating spine seals (gracefully falling back to 2D grids when WebGL is unavailable).
- **Physical 3D book & typesetting** — Arc-length page curling, subtle show-through from the reverse face, warm desk lighting, **5 desks**, **5 endpapers**, **5 independent page colors** (shader-masked so illustrations, highlights, and dark ink keep true color), live **text size / line spacing / paragraph gap** controls with anchor-locked reflow, local/system font management with weight controls, **immersive mode** (`I` / `Esc`), **wheel page-turning** (keeping `Ctrl`/`⌘` zoom), and optional **per-book pan/zoom memory**.
- **EPUB, PDF & local TXT reading** — Seamless EPUB typography (with CJK & Western font subsets) plus PDF in both **Original** and **Reflow** modes, password-protected PDF unlocking, cloud OCR for scanned/garbled PDFs, cross-mode annotation bridging, and browser-only **TXT import** with encoding detection and chapter splitting. Desktop local builds also support optional [**Legado** (阅读 3.0) LAN/WebDAV sync](./docs/legado-local.md) to import TXT books and sync reading progress.
- **Annotations, reading notebooks & bookmarks** — Highlights, underlines, traditional **Judou** punctuation marks, tags, collapsible inline Markdown notes in the page margin, illustrated physical bookmarks, and a standalone **Reading Notebook** workbench (`N`) with multi-note Markdown editing (Milkdown), one-click insertion of book highlights/canvas cards, `.md` export, and an isolated AI review thread for fact-checking drafts against the book with **Peek source** jumps.
- **Dictionary & contextual AI translation** — Built-in sharded offline **ECDICT** dictionary (bilingual definitions, Collins stars, BNC/COCA frequency tags & speech) alongside context-aware AI translation that can send cards straight to the desk canvas.
- **AI companion (Infinite Agent) & 3D desk canvas** — Passage- and book-aware Q&A backed by **hybrid vector + lexical (RRF) retrieval with BGE reranking**, durable conversation history, Markdown tables, traceable citation jumps, and optional web search. Generate **Excalidraw 3D paper cards** beside the book on the desk, then refine them anytime in the full **Excalidraw 2D editor** with synced book citations.
- **Mind maps (chapters & highlights)** — Generate persistent, cross-device AI mind maps from any table-of-contents entry or highlighted passage (saved nodes show a green check badge). Includes **5 visual themes** (*Porcelain*, *Ink*, *Grove*, *Midnight*, *Warm Sand*), collapsible branches, curved auto-fitted connectors, free pan/pinch zoom, keyboard navigation, and safe plain-text React rendering.
- **Chapter slides (HTML PPT) & AI podcasts** — Turn any chapter into a **1–10 slide** structured HTML deck across **10 layouts** and **5 themes** (16:9 on desktop, single-column on mobile; processes up to 1.2M characters via chunked summaries with no silent truncation, never executing generated JS/CSS, and cached permanently). Pair it with a **two-speaker AI podcast** (*咪仔 & 大一* in Chinese / *Kayla & Owen* in English, powered by Seed TTS v3) that auto-flips slides and spotlights talking points in sync — complete with **MP4/WebM video export** and revocable **public share links** (`/s/<token>`).
- **3D Reading Globe & location pins (Text Atlas)** — Extract historical and modern places mentioned in the text or book illustrations, inspect them on an interactive 3D terrain globe with GeoNames source links, and jump from inline teal location pins printed right on the page.
- **Reading stats, book lists & metadata** — Calendar heatmap and bar-chart **reading statistics**, evidence-backed **book list extraction** of titles mentioned inside a book, and structured OPF/colophon bibliography extraction with optional **Douban rating** matching.
- **Offline-ready PWA & mobile** — Dedicated single-page phone/tablet reader with touch curl gestures, safe-area layout, screen wake lock, and full offline shell caching.
- **DeepSeek Harness integration** — Native [`dsh-plugin/`](./dsh-plugin) connecting DSH Desktop/Web to your library with 6 agent tools, an embedded reading companion, and optional DSH local model support for translation and canvas generation.

---

## Showcase

<table>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/assets/atlas-globe.webp" alt="Interactive 3D reading globe showing Tibetan plateau terrain relief and seven Silk Road place pins with GeoNames sources" />
      <br /><sub><strong>3D Reading Globe (Text Atlas)</strong> — Terrain relief, GeoNames sources &amp; extracted book places</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/assets/atlas-pins.webp" alt="Compact mini 3D globe docked beside an open Silk Road chapter with four inline teal location pins on Chang'an, Dunhuang, Samarkand, and Baghdad" />
      <br /><sub><strong>Inline Location Pins</strong> — Mini globe synced with clickable place pins right on the book page</sub>
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center">
      <img src="./docs/assets/bookshelf-3d.webp" alt="Infinite Reader 3D walnut wooden bookshelf with 28 curved hardcover spines scaled by estimated page count, brass bookends, cover-sampled spine colors, and a pulled-out book inspector card" width="94%" />
      <br /><sub><strong>3D Wooden Bookshelf</strong> — Curved spines scaled by page count, cover-sampled palettes &amp; spring pull-out preview</sub>
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center">
      <img src="./docs/assets/infinite-agent-en.webp" alt="Infinite Agent floating panel beside an open book spread showing a quoted selection, structured Markdown table, and clickable citation chip" width="94%" />
      <br /><sub><strong>Infinite Agent</strong> — Passage-aware AI reading companion with Markdown tables, inline superscripts &amp; clickable citation jumps</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/assets/desk-canvas-en.webp" alt="3D Excalidraw hand-drawn timeline paper card resting on the walnut desk right beside the open book" />
      <br /><sub><strong>3D Desk Canvas (Excalidraw)</strong> — AI-synthesized study cards resting beside your book on the desk</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/assets/canvas-editor-en.webp" alt="Full-screen Excalidraw 2D editor displaying an editable hand-drawn timeline alongside the synced Book citations sidebar" />
      <br /><sub><strong>Excalidraw 2D Editor</strong> — Edit generated cards freely with synced book citations on the right</sub>
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center">
      <img src="./docs/assets/slides-podcast.webp" alt="Chapter HTML slide deck in history theme displaying a 16:9 timeline beside the slide outline, synced with a two-speaker AI podcast transcript and playback bar with video recording and share controls" width="94%" />
      <br /><sub><strong>Chapter Slides (HTML PPT) &amp; AI Podcast</strong> — 10 layouts, 5 themes, synced two-speaker audio, MP4/WebM export &amp; share links</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/assets/mindmap-themes.webp" alt="Four mind-map visual themes displayed in a 2x2 grid: Porcelain, Ink, Grove, and Midnight" />
      <br /><sub><strong>Mind Map Themes</strong> — Porcelain, Ink, Grove, Midnight &amp; Warm Sand (chapters &amp; highlights)</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/assets/reading-notebook.webp" alt="Three-column standalone Reading Notebook workbench with note list, Milkdown Markdown editor, and isolated AI review panel citing chapter passages" />
      <br /><sub><strong>Reading Notebook</strong> — Multi-note Markdown workbench with isolated AI fact-checking &amp; Peek source</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/assets/appearance-en.webp" alt="Reading appearance panel with typography sliders, wheel mode, desk, endpaper, and page color controls" />
      <br /><sub><strong>Appearance &amp; Typography</strong> — Live sliders, wheel mode, view memory, desks, endpapers &amp; page colors</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/assets/page-colors.webp" alt="Four independent page color presets: Cream, Mist blue, Mint, and Blush" />
      <br /><sub><strong>Independent Page Colors</strong> — Cream, Mist blue, Mint &amp; Blush with matching page-stack edges</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/assets/immersive-en.webp" alt="Pure distraction-free immersive reading mode on desktop" />
      <br /><sub><strong>Immersive Mode</strong> — Press <code>I</code> to hide every control; press <code>Esc</code> to return</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/assets/bookmark.webp" alt="Illustrated physical bookmark resting inside an open Chinese spread" />
      <br /><sub><strong>Physical Bookmarks &amp; CJK Typography</strong> — Crisp WenKai subsets &amp; warm paper lighting</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="./docs/assets/mobile-reading.webp" alt="Mobile single-page reader in Mint paper next to the 4-column toolbar and appearance sheet" />
      <br /><sub><strong>Mobile Single-Page Reader</strong> — Touch curl, wake lock, typography sliders &amp; 4-column controls</sub>
    </td>
    <td width="50%" align="center">
      <img src="./docs/assets/shelf-en.webp" alt="Infinite Reader bookshelf view with built-in sample books" />
      <br /><sub><strong>Bookshelf</strong> — Spacious, Compact &amp; 3D wooden cabinet views with search and reading progress</sub>
    </td>
  </tr>
</table>

---

## Quick Start (Local Mode)

No backend or API keys required. Books and annotations stay in your browser's IndexedDB.

**Prerequisites:** Node.js `22.12+`

```bash
git clone https://github.com/dracohu2025-cloud/infinite-reader.git
cd infinite-reader

npm --prefix web ci
VITE_BACKEND=local npm --prefix web run dev
```

Open:
- English sample: <http://localhost:5173/?sample=alice&lang=en>
- Chinese sample: <http://localhost:5173/?sample=zh&lang=zh-CN>

You can also open your own EPUB, PDF, or TXT files on the local shelf, and optionally pair desktop Chrome/Edge with [**Legado** (阅读 3.0)](./docs/legado-local.md) via a companion extension to import phone TXT books and sync reading progress. Cloud sync, AI companion, OCR, desk canvas, mind maps, slides/podcasts, and online reading maps are powered by the Cloudflare Worker backend below.

## Self-Hosting

The full-stack deployment runs on a single Cloudflare Worker serving both static frontend assets and `/api/*` endpoints, backed by D1, R2, Queues, Workers AI, Vectorize, and Durable Objects (plus optional Google OAuth, email login, DeepSeek LLM, and Stripe billing).

- Backend setup, environment variables, and deployment guide: [`worker/README.md`](./worker/README.md)
- REST & SSE API reference: [`worker/API.md`](./worker/API.md)
- Frontend development notes: [`web/README.md`](./web/README.md)

## DSH Plugin

Use Infinite Reader inside [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) Desktop or Web with 6 reading agent tools and an embedded 3D companion panel. See [`dsh-plugin/README.md`](./dsh-plugin/README.md) for installation and configuration instructions.

---

## Repository Structure

| Directory | Responsibility |
| --- | --- |
| [`web/`](./web) | React 19 UI, Vite build, Three.js 3D book engine, typesetting, PDF/EPUB loaders, and offline PWA |
| [`worker/`](./worker) | Hono on Cloudflare Workers for login, D1/R2 storage, vector search, async indexing, AI agent, OCR, and billing |
| [`shared/`](./shared) | Shared TypeScript types, layout/citation helpers, validation schemas, and `[zh, en]` i18n catalog |
| [`dsh-plugin/`](./dsh-plugin) | DeepSeek Harness plugin proxying reader views and exposing 6 Agent tools |
| [`docs/`](./docs) | Architecture specs, rendering deep dives, and gallery assets |

### Selected Documentation

- **Reading & UI:** [Phone reading](./docs/phone-reading.md) · [Cross-page selection](./docs/cross-page-selection.md) · [Judou punctuation](./docs/judou.md) · [Inline Markdown notes](./docs/inline-note-markdown.md) · [i18n](./docs/i18n.md)
- **Formats:** [PDF architecture](./docs/pdf-support-architecture.md) · [Book bibliography](./docs/book-bibliography.md) · [Local Legado integration](./docs/legado-local.md)
- **AI, Study Tools & Maps:** [Pi Agent integration](./docs/pi-agent-integration.md) · [Desk Canvas Agent](./docs/desk-canvas-agent.md) · [Chapter & highlight mind maps](./docs/chapter-mindmaps.md) · [Mind-map themes](./docs/mindmap-themes.md) · [Chapter slides (HTML PPT)](./docs/reader-chapter-slides.md) · [3D Reading Maps (Text Atlas)](./docs/text-atlas.md)

---

## Verification & Contributing

Every push and pull request runs [CI checks](./.github/workflows/ci.yml) covering repository contract, linting, unit tests, production build, Worker tests, DSH plugin checks, and Chrome E2E suites.

```bash
# Repository contract, font licenses & i18n catalog
node web/scripts/check-pr-contract.mjs

# Frontend lint, unit tests & build
npm --prefix web run lint
(cd web && find src -name '*.test.ts' -print0 | sort -z | xargs -0 node --experimental-transform-types --test)
npm --prefix web run build

# Worker typecheck & test suite
npm --prefix worker run typecheck
npm --prefix worker test
```

Contributions are warmly welcomed! Please read [`CONTRIBUTING.md`](./CONTRIBUTING.md), our [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md), and [`SECURITY.md`](./SECURITY.md) before opening a PR or reporting an issue.

> Public source snapshots are published alongside production releases of [`ereader.space`](https://ereader.space).

## License

Original source code and documentation are licensed under the [Apache License 2.0](./LICENSE). Third-party libraries, fonts, and map data retain their respective terms and attributions — see [`NOTICE`](./NOTICE).

---

## Star History

<a href="https://www.star-history.com/#dracohu2025-cloud/infinite-reader&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=dracohu2025-cloud/infinite-reader&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=dracohu2025-cloud/infinite-reader&type=Date" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=dracohu2025-cloud/infinite-reader&type=Date" />
  </picture>
</a>
