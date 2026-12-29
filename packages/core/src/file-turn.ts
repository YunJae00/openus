import { readFile as read } from 'node:fs/promises'
import { resolve } from 'node:path'

const reads = new Map<string, Set<Promise<unknown>>>()
const replaces = new Map<string, Promise<unknown>>()

export async function reading<T>(file: string, work: () => Promise<T>): Promise<T> {
  const key = resolve(file)
  for (let held = replaces.get(key); held; held = replaces.get(key)) await held
  const open = reads.get(key) ?? new Set()
  reads.set(key, open)
  const one = work()
  open.add(one)
  try { return await one } finally {
    open.delete(one)
    if (!open.size && reads.get(key) === open) reads.delete(key)
  }
}

export function replacing<T>(files: string[], work: () => Promise<T>): Promise<T> {
  const keys = files.map(file => resolve(file))
  const next = Promise.all(keys.map(key => replaces.get(key))).then(async () => {
    await Promise.allSettled(keys.flatMap(key => [...reads.get(key) ?? []]))
    return work()
  })
  const tail = next.then(() => undefined, () => undefined)
  for (const key of keys) replaces.set(key, tail)
  void tail.then(() => { for (const key of keys) if (replaces.get(key) === tail) replaces.delete(key) })
  return next
}

export const readFile = ((file: Parameters<typeof read>[0], ...rest: unknown[]) => {
  const run = () => (read as (...args: unknown[]) => Promise<unknown>)(file, ...rest)
  return typeof file === 'string' ? reading(file, run) : run()
}) as typeof read
