const GROUP_VALUES = 12
const GROUP_LINES = 80

type Line = Record<string, string | number>
export interface TableSums { rows: number; total: Line; by: Line[]; computed: string }

function amount(cell: unknown): number | undefined {
  if (typeof cell === 'number') return Number.isFinite(cell) ? cell : undefined
  if (typeof cell !== 'string') return undefined
  const text = cell.trim()
  return /^-?\d[\d,]*(\.\d+)?$/.test(text) ? Number(text.replaceAll(',', '')) : undefined
}

function tableSums(rows: unknown[][]): TableSums | undefined {
  const [head, ...body] = rows
  const names = (head ?? []).map(name => String(name ?? '').trim())
  if (body.length < 2 || names.some(name => !name) || new Set(names).size !== names.length) return undefined
  const columns = names.map((name, at) => {
    const cells = body.map(row => row[at] ?? '')
    const distinct = new Set(cells.map(String)).size
    return { name, at, group: distinct >= 2 && distinct <= GROUP_VALUES && distinct * 2 <= body.length,
      numeric: cells.some(cell => cell !== '') && cells.every(cell => cell === '' || amount(cell) !== undefined) }
  })
  const sums = columns.filter(column => column.numeric), groups = columns.filter(column => column.group)
  if (!sums.length) return undefined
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
  const sets = [...groups.map(one => [one]), ...groups.flatMap((one, at) => groups.slice(at + 1).map(other => [one, other]))]
  for (const picked of sets) {
    const next = lines(picked)
    if (by.length + next.length > GROUP_LINES) break
    by.push(...next)
  }
  return { rows: body.length, total: lines([])[0]!, by, computed: 'by code over every row of the table, not only the rows shown' }
}

export async function fileTableSums(ext: string, data: Buffer | string): Promise<({ sheet?: string } & TableSums)[]> {
  if (ext !== '.xlsx' && ext !== '.csv' && ext !== '.tsv') return []
  const XLSX = await import('xlsx')
  const book = typeof data === 'string' ? XLSX.read(data.replace(/^\uFEFF/, ''), { type: 'string', raw: true }) : XLSX.read(data, { type: 'buffer' })
  return book.SheetNames.flatMap((sheet) => {
    const found = tableSums(XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[sheet]!, { header: 1, raw: true, defval: '' }))
    return found ? [{ ...(ext === '.xlsx' ? { sheet } : {}), ...found }] : []
  })
}
