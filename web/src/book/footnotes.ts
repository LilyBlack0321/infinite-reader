import type { Footnote } from './types'

const typeOf = (el: Element) => `${el.getAttribute('epub:type') || el.getAttributeNS('http://www.idpf.org/2007/ops', 'type') || ''} ${el.getAttribute('role') || ''}`.split(/\s+/)
const hasType = (el: Element, names: string[]) => typeOf(el).some(t => names.includes(t))
const noteClass = (el: Element) => /(?:^|\s)(?:footnote|endnote)(?:\s|$)/i.test(el.getAttribute('class') || '')
const isBacklink = (el: Element) => hasType(el, ['backlink', 'doc-backlink']) || /^[↩↵↑←]+$/.test(el.textContent?.trim() || '')
const MARKER_RE = /^(?:\d+|\[\d+\]|\(\d+\)|【\d+】|〔\d+〕|[\u2460-\u2473])$/
const normalizeMarker = (text: string | null | undefined) => (text || '').trim().normalize('NFKC')

function escapeRegExp(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function linkTargets(link: Element, basePath: string, expectedPath: string, expectedId: string, resolvePath: (base: string, href: string) => string) {
  const href = link.getAttribute('href') || '', hash = href.indexOf('#')
  if (hash < 0 || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href)) return false
  try {
    const sourcePath = hash === 0 ? basePath : resolvePath(basePath, href)
    // IDs such as N-1 or z1 can repeat across documents; verify both path and fragment.
    return sourcePath === expectedPath && decodeURIComponent(href.slice(hash + 1)) === expectedId
  } catch { return false }
}

export type IsSuperscriptFn = (el: Element, docPath: string) => Promise<boolean> | boolean

const isNoteMarkElement = async (el: Element, docPath: string, isSuperscript?: IsSuperscriptFn) =>
  !!el.closest('sup, .note, .footnote-mark, .noteref') || (isSuperscript ? await isSuperscript(el, docPath) : false)

/** Some publishers mark numbered return links as noteref too. Follow the other
 * anchor back once: if it points to our containing definition, this is the return. */
async function isDefinitionBacklink(
  a: Element,
  target: Element,
  doc: Document,
  path: string,
  targetPath: string,
  resolvePath: (base: string, href: string) => string,
  isSuperscript?: IsSuperscriptFn,
) {
  if (target.localName !== 'a') return false
  if (!hasType(target, ['noteref', 'doc-noteref']) && !(await isNoteMarkElement(target, targetPath, isSuperscript))) return false
  const href = target.getAttribute('href') || '', hash = href.indexOf('#')
  if (hash < 0 || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href)) return false
  try {
    if ((hash === 0 ? targetPath : resolvePath(targetPath, href)) !== path) return false
    const definition = doc.getElementById(decodeURIComponent(href.slice(hash + 1)))
    if (!definition) return false
    if (definition !== a && definition.contains(a)) return true
    return definition === a && !hasType(a, ['noteref', 'doc-noteref']) && !(await isNoteMarkElement(a, path, isSuperscript))
  } catch { return false }
}

/** EPUB 2 endnotes often use .note links or CSS superscripts (`vertical-align: super`) with
 * either arrow backlinks (`↩`) or reciprocal numbered links (`[13]` ↔ `[13]`). */
async function isLinkedEndnote(
  a: Element,
  body: Element,
  path: string,
  targetPath: string,
  resolvePath: (base: string, href: string) => string,
  isSuperscript?: IsSuperscriptFn,
) {
  const sourceId = a.getAttribute('id')
  const label = normalizeMarker(a.textContent)
  if (!sourceId || !MARKER_RE.test(label) || !(await isNoteMarkElement(a, path, isSuperscript))) return false
  const bodyText = normalizeMarker(body.textContent)
  return Array.from(body.querySelectorAll('a')).some(link => {
    if (!linkTargets(link, targetPath, path, sourceId, resolvePath)) return false
    if (isBacklink(link)) return true
    const linkLabel = normalizeMarker(link.textContent)
    return linkLabel === label && bodyText.startsWith(label) && bodyText.length > label.length
  })
}

/** Resolve only local, identifiable notes. Ordinary links and missing targets remain text. */
export async function resolveFootnotes(
  doc: Document,
  path: string,
  resolvePath: (base: string, href: string) => string,
  readDocument: (path: string) => Promise<Document | null>,
  definitions?: WeakMap<Element, string>,
  isSuperscript?: IsSuperscriptFn,
): Promise<WeakMap<Element, Footnote>> {
  const notes = new WeakMap<Element, Footnote>()
  for (const a of Array.from(doc.getElementsByTagNameNS('*', 'a'))) {
    const href = a.getAttribute('href') || ''
    const hash = href.indexOf('#')
    if (hash < 0 || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href)) continue
    let targetPath: string, id: string
    try {
      targetPath = hash === 0 ? path : resolvePath(path, href)
      id = decodeURIComponent(href.slice(hash + 1))
    } catch { continue }
    if (!id || isBacklink(a)) continue
    const targetDoc = targetPath === path ? doc : await readDocument(targetPath)
    const target = targetDoc?.getElementById(id)
    if (!target || target === a || target.contains(a)) continue
    if (await isDefinitionBacklink(a, target, doc, path, targetPath, resolvePath, isSuperscript)) continue
    const semantic = hasType(a, ['noteref', 'doc-noteref']) || hasType(target, ['footnote', 'endnote', 'doc-footnote', 'doc-endnote'])
    const marked = (await isNoteMarkElement(a, path, isSuperscript)) && (noteClass(target) || /^f(?:oot)?n\d/i.test(id))
    // Some EPUBs mark only the image link and its matching list item with classes.
    const imageNote = noteClass(a) && target.matches('li.footnote-item, li.endnote-item')
      && !a.textContent?.trim() && a.querySelectorAll('img, image').length === 1
    // Some EPUB 2 books put the ID on an empty anchor inside the note paragraph.
    let body = target.localName === 'a' && target.parentElement && /^(p|li|aside)$/i.test(target.parentElement.localName) ? target.parentElement : target
    // Numbered endnotes may span several paragraphs, with the return link in the
    // last one. Stay within one list item and never absorb another anchored note.
    const item = body.parentElement
    if (item?.localName === 'li' && item.firstElementChild === body && !item.querySelector('li') &&
      !Array.from(item.querySelectorAll('[id]')).some(el => !body.contains(el)) &&
      await isLinkedEndnote(a, item, path, targetPath, resolvePath, isSuperscript)) body = item
    if (!semantic && !marked && !imageNote && !(await isLinkedEndnote(a, body, path, targetPath, resolvePath, isSuperscript))) continue
    const sourceId = a.getAttribute('id')
    const label = normalizeMarker(a.textContent)
    const clone = body.cloneNode(true) as Element
    for (const link of Array.from(clone.querySelectorAll('a'))) {
      if (isBacklink(link)) {
        link.remove()
      } else if (sourceId && MARKER_RE.test(label) && normalizeMarker(link.textContent) === label &&
        linkTargets(link, targetPath, path, sourceId, resolvePath)) {
        link.remove()
      }
    }
    for (const unsafe of Array.from(clone.querySelectorAll('script, style'))) unsafe.remove()
    for (const br of Array.from(clone.querySelectorAll('br'))) br.replaceWith('\n')
    for (const p of Array.from(clone.querySelectorAll('p, li, div'))) p.append('\n')
    let text = (clone.textContent || '').replace(/[\t \u00a0]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim()
    if (/^\d+$/.test(label)) text = text.replace(new RegExp(`^\\s*(?:\\[${label}\\]|${label}[.、．])\\s*`), '')
    else if (MARKER_RE.test(label)) text = text.replace(new RegExp(`^\\s*${escapeRegExp(label)}\\s*`), '')
    if (text) {
      const key = `${targetPath}#${id}`
      notes.set(a, { id: key, text })
      // Plain-text popups cannot replace illustrations or tables in a definition.
      if (!body.querySelector('img, image, svg, table')) definitions?.set(body, key)
    }
  }
  return notes
}
