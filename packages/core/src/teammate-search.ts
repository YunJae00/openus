import type { AgentTool } from './agent-loop.js'
import { askedCount, rankLinks } from './search-template.js'
import { isSearchPage, rowsOf } from './team-hire-tools.js'
import { READING_CAP } from './page-report.js'

interface CheckedSearchOptions {
  want?: number
  ask(): string
  wider?(): string
  pages?: { read(url: string, signal?: AbortSignal): Promise<string>; got(lines: string[]): void }
}
const PAGE_CHARS = READING_CAP + 500, OPEN_AT_ONCE = 2, PAGE_MS = 5000
const inPeriod = (out: string, rows: number): number => { const first = /^The first (\d+) are from the last /m.exec(out); return first ? Number(first[1]) : /^None is from the last /m.test(out) ? 0 : rows }
const COUNTED_LINE = /^They asked for \d+: /
export function checkedSearch(tool: AgentTool, by: CheckedSearchOptions): AgentTool {
  let openedFor: string | undefined
  const opened = new Set<string>()
  return {
    ...tool,
    async run(args, context) {
      const out = await tool.run(args, context)
      if (!/^results for "/.test(out) || context.signal?.aborted) return out
      const ask = by.ask(), signal = context.signal
      const stopped = new Promise<undefined>(resolve => { if (signal?.aborted) resolve(undefined); else signal?.addEventListener('abort', () => resolve(undefined), { once: true }) })
      const first = rowsOf(out), split = inPeriod(out, first.length), recent = first.slice(0, split), older = first.slice(split)
      const seen = new Set(first.map(row => row.url))
      const readPage = async (url: string): Promise<string> => {
        let timer: ReturnType<typeof setTimeout> | undefined
        const late = new Promise<string>(resolve => { timer = setTimeout(() => resolve(''), PAGE_MS) })
        const text = await Promise.race([by.pages!.read(url, signal).catch(() => ''), stopped.then(() => ''), late]).finally(() => clearTimeout(timer))
        return !/^page "/m.test(text) ? '' : text.split('\n').map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n').slice(0, PAGE_CHARS)
      }
      if (openedFor !== ask) { opened.clear(); openedFor = ask }
      const room = Math.max(OPEN_AT_ONCE, by.want ?? 0) - opened.size
      if (by.pages && room > 0) {
        const candidates = first.filter(row => !isSearchPage(row.url) && !opened.has(row.url)).map(row => ({ text: row.title ?? row.text, url: row.url }))
        for (const { url } of rankLinks(candidates, ask, Math.min(OPEN_AT_ONCE, room), undefined, by.wider?.())) {
          opened.add(url)
          void readPage(url).then(text => { if (text) by.pages!.got([`The page at ${url}, opened and read:`, text, '']) })
        }
      }
      const count = ask.split('\n').map(line => askedCount(line)).filter(Boolean).at(-1)
      const words = ask.split('\n').at(-1)!.trim().slice(0, 80)
      if (count && recent.length < count && words && words !== String(args['query'] ?? '') && !signal?.aborted) {
        const found = await tool.run({ ...args, query: words }, context).catch(() => '')
        const rows = /^results for "/.test(found) ? rowsOf(found) : [], cut = inPeriod(found, rows.length), fresh = rows.filter(row => !seen.has(row.url))
        recent.push(...rows.slice(0, cut).filter(row => fresh.includes(row))); older.push(...rows.slice(cut).filter(row => fresh.includes(row)))
      }
      const shown = [...recent, ...older], lines = out.split('\n'), head = lines.findIndex(line => line.startsWith('- '))
      const short = count && recent.length < count ? [`${recent.length} of these rows are from the period asked, for the ${count} asked: list those that are what was asked, and say the number you list plainly as part of the answer.`] : []
      const before = lines.slice(0, head < 0 ? 1 : head).filter(line => !(short.length && COUNTED_LINE.test(line)))
      const after = lines.slice(head < 0 ? 1 : head).filter(line => !line.startsWith('- '))
      return [...before, ...short, ...shown.map(row => row.line), ...after].join('\n')
    },
  }
}
