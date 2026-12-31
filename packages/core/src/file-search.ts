import { opendir, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import type { FileFound, FileSearchResult } from './file-work.js'

const skip = new Set(['node_modules', 'appdata', 'library'])
export const FOUND_MAX = 500
export const ROOT_SCAN = 8000
const within = (root: string, path: string) => { const part = relative(root, path); return !part || (part !== '..' && !part.startsWith('../') && !part.startsWith('..\\') && !isAbsolute(part)) }

export async function findLocalFiles(roots: string[], privateDir: string, query: string, signal?: AbortSignal): Promise<FileSearchResult> {
  signal?.throwIfAborted()
  const privateRoot = await realpath(privateDir)
  const tokens = query.normalize('NFC').toLocaleLowerCase().split(/\s+/).filter(Boolean)
  if (!tokens.length || query.length > 120) throw new Error('Supply a filename query up to 120 characters.')
  const matches: FileFound[] = []
  const visited = new Set<string>()
  let scanned = 0, limited = false, ended = false
  const deadline = Date.now() + 2500
  const stopped = () => ended || signal?.aborted || scanned >= ROOT_SCAN || matches.length > FOUND_MAX || Date.now() >= deadline
  const walk = async (root: string, dir: string, depth: number): Promise<void> => {
    if (stopped()) { limited = true; return }
    if (within(privateRoot, dir) || visited.has(dir)) return
    visited.add(dir)
    try {
      const handle = await opendir(dir)
      for await (const entry of handle) {
        if (stopped()) { limited = true; break }
        scanned++
        if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue
        const path = join(dir, entry.name)
        if (within(privateRoot, path)) continue
        if (entry.isDirectory()) {
          if (skip.has(entry.name.toLowerCase())) continue
          if (depth >= 4) { limited = true; continue }
          await walk(root, path, depth + 1)
        } else if (entry.isFile() && tokens.every(token => relative(root, path).normalize('NFC').toLocaleLowerCase().includes(token))) {
          const info = await stat(path).catch(() => undefined)
          if (stopped()) { limited = true; break }
          matches.push({ path, name: entry.name, folder: dir, ...(info ? { modified: info.mtime.toISOString() } : {}) })
        }
      }
    } catch { limited = true }
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  let cancel: (() => void) | undefined
  try {
    await Promise.race([
      (async () => { for (const root of roots) { scanned = 0; if (stopped()) break; const path = await realpath(root).catch(() => null); if (path) await walk(path, path, 0); else limited = true } })(),
      new Promise<void>(resolve => { timer = setTimeout(() => { limited = true; ended = true; resolve() }, 2500); cancel = () => { ended = true; resolve() }; signal?.addEventListener('abort', cancel, { once: true }) }),
    ])
    signal?.throwIfAborted()
    return { matches: matches.sort((a, b) => (b.modified ?? '').localeCompare(a.modified ?? '')).slice(0, FOUND_MAX), limited: limited || matches.length > FOUND_MAX }
  } finally { ended = true; clearTimeout(timer); if (cancel) signal?.removeEventListener('abort', cancel) }
}
