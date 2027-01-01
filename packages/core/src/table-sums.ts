const GROUP_VALUES = 12
const GROUP_LINES = 80
const DAY_ROWS = 200
const DAY_MS = 86_400_000

type Line = Record<string, string | number>
export interface TableSums { rows: number; total: Line; by: Line[]; days?: { column: string; today: string; daysBeforeToday: (number | null)[] }[]; computed: string }

function amount(cell: unknown): number | undefined {
  if (typeof cell === 'number') return Number.isFinite(cell) ? cell : undefined
  if (typeof cell !== 'string') return undefined
  const text = cell.trim()
  return /^-?\d[\d,]*(\.\d+)?$/.test(text) ? Number(text.replaceAll(',', '')) : undefined
}

function dayOf(cell: unknown): number | undefined {
  const found = typeof cell === 'string' ? /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})$/.exec(cell.trim()) : null
  if (!found) return undefined
  const [year, month, day] = found.slice(1).map(Number) as [number, number, number], at = new Date(Date.UTC(year, month - 1, day))
  return at.getUTCMonth() === month - 1 && at.getUTCDate() === day ? at.getTime() / DAY_MS : undefined
}

function tableSums(rows: unknown[][], now: Date): TableSums | undefined {
  const [head, ...body] = rows
  const names = (head ?? []).map(name => String(name ?? '').trim())
  if (body.length < 2 || names.some(name => !name) || new Set(names).size !== names.length) return undefined
  const columns = names.map((name, at) => {
    const cells = body.map(row => row[at] ?? '')
    const distinct = new Set(cells.map(String)).size
    const dated = cells.some(cell => cell !== '') && cells.every(cell => cell === '' || dayOf(cell) !== undefined)
    return { name, at, cells, dated, group: distinct >= 2 && (dated || distinct <= GROUP_VALUES) && distinct * 2 <= body.length,
      numeric: cells.some(cell => cell !== '') && cells.every(cell => cell === '' || amount(cell) !== undefined) }
  })
  const sums = columns.filter(column => column.numeric), groups = columns.filter(column => column.group)
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / DAY_MS
  const days = body.length > DAY_ROWS ? [] : columns.filter(column => column.dated).map(column => (
    { column: column.name, today: new Date(today * DAY_MS).toISOString().slice(0, 10), daysBeforeToday: column.cells.map(cell => cell === '' ? null : today - dayOf(cell)!) }))
  if (!sums.length && !days.length) return undefined
  const lines = (picked: typeof groups): Line[] => {
    const found = new Map<string, Line>(), added = sums.filter(column => !picked.includes(column))
    for (const row of body) {
      const key = JSON.stringify(picked.map(column => String(row[column.at] ?? '')))
      const line = found.get(key) ?? { ...Object.fromEntries(picked.map(column => [column.name, String(row[column.at] ?? '')])), rows: 0, ...Object.fromEntries(added.map(column => [column.name, 0])) }
      line['rows'] = (line['rows'] as number) + 1
      for (const column of added) line[column.name] = Number(((line[column.name] as number) + (amount(row[column.at]) ?? 0)).toFixed(6))
      found.set(key, line)
    }
    return [...found.values()]
  }
  const by: Line[] = []
  const plain = groups.filter(column => !column.dated)
  const sets = [...plain.map(one => [one]), ...groups.filter(column => column.dated).map(one => [one]), ...plain.flatMap((one, at) => plain.slice(at + 1).map(other => [one, other]))]
  for (const picked of sets) {
    const next = lines(picked)
    if (by.length + next.length > GROUP_LINES) break
    by.push(...next)
  }
  return { rows: body.length, total: lines([])[0]!, by, ...(days.length ? { days } : {}), computed: 'by code over every row of the table, not only the rows shown' }
}

export async function fileTableSums(ext: string, data: Buffer | string, now = new Date()): Promise<({ sheet?: string } & TableSums)[]> {
  if (ext !== '.xlsx' && ext !== '.csv' && ext !== '.tsv') return []
  const XLSX = await import('xlsx')
  const book = typeof data === 'string' ? XLSX.read(data.replace(/^\uFEFF/, ''), { type: 'string', raw: true }) : XLSX.read(data, { type: 'buffer' })
  return book.SheetNames.flatMap((sheet) => {
    const found = tableSums(XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[sheet]!, { header: 1, raw: true, defval: '' }), now)
    return found ? [{ ...(ext === '.xlsx' ? { sheet } : {}), ...found }] : []
  })
}
