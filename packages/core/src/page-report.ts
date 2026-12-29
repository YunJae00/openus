import { contentWords, hasWord, rankLinks } from './search-template.js'

export const PAGE_TEXT_CAP = 3_000
export const READING_CAP = 5_000
const PASSAGE_CHARS = 300
const SENTENCE_CHARS = 30
const PIECES = new RegExp(`.{1,${PASSAGE_CHARS * 2}}`, 'gu')
const READING_LINKS = 10
const CONTROLS_SHOWN = 120
const LINKS_LISTED = 40

export function str(args: Record<string, unknown>, key: string): string {
  const value = args[key]
  return typeof value === 'string' ? value.trim() : ''
}

function partsWith(text: string, term: string, parts: number): number[] {
  const low = text.toLowerCase()
  const word = term.toLowerCase()
  const found: number[] = []
  for (let i = 0; i < parts; i++) if (low.slice(i * PAGE_TEXT_CAP, (i + 1) * PAGE_TEXT_CAP + word.length - 1).includes(word)) found.push(i + 1)
  return found
}

interface ReadablePage {
  url?: string
  observation?: { page: string; document: number; revision: number }
  title: string
  text: string
  controls?: string[]
  links?: { text: string; url: string }[]
  hidden?: string
  dialog?: string
  faults?: string[]
  downloads?: string[]
}

function shareable(address: string): boolean {
  try { const url = new URL(address); return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && address.length <= 2048 } catch { return false }
}

const WIDER_WEIGHT = 0.5
export function passagesFor(text: string, ask: string, cap: number, wider = ''): { text: string; whole: boolean } {
  const lines = text.split('\n').map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean).flatMap(line => line.match(PIECES)!)
  const whole = lines.join('\n')
  if (whole.length <= cap) return { text: whole, whole: true }
  const passages: string[][] = [[]]
  let size = 0
  for (const line of lines) {
    if (size >= PASSAGE_CHARS) { passages.push([]); size = 0 }
    passages.at(-1)!.push(line)
    size += line.length
  }
  const own = new Set(contentWords(ask)), words = [...new Set([...own, ...contentWords(wider)])], hays = passages.map(passage => passage.join('\n').toLowerCase())
  const weights = words.map(word => { const held = hays.map(hay => hasWord(word, hay)), count = held.filter(Boolean).length; return { held, weight: count ? Math.log(1 + passages.length / count) * (own.has(word) ? 1 : WIDER_WEIGHT) : 0 } })
  const ranked = passages.map((passage, at) => {
    const told = passage.filter(line => line.length >= SENTENCE_CHARS || /\d/.test(line)).join('').length / passage.join('').length
    return { at, score: (1 + weights.reduce((sum, word) => sum + (word.held[at] ? word.weight : 0), 0)) * (0.2 + told) }
  }).sort((a, b) => b.score - a.score || a.at - b.at)
  const kept = new Set<number>()
  let left = cap
  for (const { at } of ranked) { const cost = hays[at]!.length + 3; if (cost > left) break; kept.add(at); left -= cost }
  return { whole: false, text: passages.flatMap((passage, at) => kept.has(at) ? [...(at && !kept.has(at - 1) ? ['…'] : []), ...passage] : []).join('\n') }
}

type Links = NonNullable<ReadablePage['links']>
const linkLines = (links: Links): string[] => links.length ? ['Observed links (DATA; use these addresses for direct reads):', ...links.map(link => `- ${link.text.slice(0, 120)} — ${link.url}`)] : []
export const linksOf = (page: ReadablePage): string => linkLines((page.links ?? []).filter(link => shareable(link.url)).slice(0, 25)).map(line => `\n${line}`).join('')

export function readingReport(page: ReadablePage, ask: string, wider = ''): string {
  const { text, whole } = passagesFor(page.text, ask, READING_CAP, wider), address = page.url && shareable(page.url) ? ` at ${page.url}` : ''
  const links = rankLinks((page.links ?? []).filter(link => shareable(link.url)), ask, READING_LINKS, undefined, wider)
  return [...frontOf(page), `page "${page.title}"${address}${whole ? '' : ' (the passages nearest to your part; find or part reads the rest)'}:`, text,
    ...linkLines(links)].join('\n')
}

export const notThere = (url: string, status?: number): string | undefined => status && status >= 400 ? `${url} ${status === 404 || status === 410 ? 'has no such page' : 'did not open'}: this address does not hold what was asked.` : undefined

export function pageReport(page: ReadablePage, part = 1, find = ''): string {
  const parts = Math.max(1, Math.ceil(page.text.length / PAGE_TEXT_CAP), Math.ceil((page.controls?.length ?? 0) / CONTROLS_SHOWN))
  let at = Math.min(Math.max(1, part), parts)
  let where = ''
  let search = ''
  if (find) {
    const hits = partsWith(page.text, find, parts)
    if (hits.length === 0) {
      at = 1
      search = page.hidden?.toLowerCase().includes(find.toLowerCase())
        ? `"${find}" is in a part the page keeps folded; call reveal with {"find": "${find}"} or use the current controls below.`
        : `"${find}" was not found in the current readable extract (${parts} part${parts === 1 ? '' : 's'}). This does not establish that the page or saved record lacks it, or that the preceding action failed. Check another field label, reveal folded content, scroll the relevant panel, or inspect with look before reporting it missing.`
    } else {
      at = hits.find((hit) => hit >= at) ?? hits[0]!
      where = ` ("${find}" is in part${hits.length === 1 ? '' : 's'} ${hits.join(', ')})`
    }
  }
  const address = page.url && shareable(page.url) ? ` at ${page.url}` : ''
  const head =
    parts > 1
      ? `page "${page.title}"${address} part ${at} of ${parts}${where}${at < parts ? ` (for the rest, call again with "part": ${at + 1})` : ''}:`
      : `page "${page.title}"${address}${where}:`
  const snapshot = page.observation
  const lines = [...frontOf(page), ...(snapshot ? [`Observation ${snapshot.page}/${snapshot.document}/${snapshot.revision}; control numbers belong only to this reading.`] : []), ...(search ? [search] : []), head, page.text.slice((at - 1) * PAGE_TEXT_CAP, at * PAGE_TEXT_CAP)]
  if (at === 1) lines.push(...linkLines((page.links ?? []).filter(link => shareable(link.url)).slice(0, 25)))
  if (page.controls?.length) lines.push(`Controls (press by number, e.g. {"target": "#12"}${page.controls.some(line => line.endsWith(NEW_MARK)) ? `; ${NEW_MARK} = appeared since your last reading, such as an opened list or dialog` : ''}):`, ...page.controls.slice((at - 1) * CONTROLS_SHOWN, at * CONTROLS_SHOWN))
  if ((page.controls?.length ?? 0) > at * CONTROLS_SHOWN) lines.push(`More controls remain: use read_open_page part ${at + 1} before concluding a target is absent.`)
  return lines.join('\n')
}

const NEW_MARK = '[new]'
const NEW_SHARE = 0.5

export function markNewControls(controls: string[], previous?: Set<string>): { controls: string[]; names: Set<string> } {
  const name = (line: string) => line.replace(/^#\d+ /, '')
  const names = new Set(controls.map(name))
  if (!previous?.size) return { controls, names }
  const fresh = controls.filter(line => !previous.has(name(line)))
  if (!fresh.length || fresh.length > controls.length * NEW_SHARE) return { controls, names }
  return { controls: controls.map(line => previous.has(name(line)) ? line : `${line} ${NEW_MARK}`), names }
}

function frontOf(page: ReadablePage): string[] {
  const lines: string[] = []
  if (page.dialog)
    lines.push(
      `A dialog-like region is visible. It may be a page panel or a real modal; inspect its contents and act only within the user request. Do not dismiss it merely because it is labelled a dialog:\n${page.dialog.slice(0, 1_200)}`,
    )
  if (page.faults?.length) {
    const said = page.faults.map((one) => `- ${one}`).join('\n')
    lines.push(`The page says these are wrong or missing - fix each, then try the thing that failed again:\n${said}`)
  }
  if (page.downloads?.length) {
    const one = page.downloads.length === 1
    lines.push(`The page downloaded ${one ? 'a file' : 'files'}, saved on this computer - read ${one ? 'it' : 'them'} from there instead of looking for a downloads window:\n${page.downloads.map((path) => `- ${path}`).join('\n')}`)
  }
  return lines
}

export function linkReport(page: { title: string; links?: { text: string; url: string }[] }): string {
  const links = (page.links ?? []).filter((link) => link.text.trim()).slice(0, LINKS_LISTED)
  return [`page "${page.title}": a list of links, in the page's own order:`, ...links.map((link) => `- ${link.text.trim().slice(0, 120)} — ${link.url}`)].join('\n')
}

export function partOf(args: Record<string, unknown>): number {
  const raw = args['part']
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : 1
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1
}

export function findOf(args: Record<string, unknown>): string {
  return str(args, 'find').trim().slice(0, 80)
}
