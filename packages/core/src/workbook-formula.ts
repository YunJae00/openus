export type FormulaCell = string | number | boolean | null | { formula: string }
export type FormulaValue = string | number | boolean | null
type Sheet = { sheet: string; rows: FormulaCell[][] }
type Result = FormulaValue | FormulaValue[]

const TOKEN = /\s*(?:(\d+(?:\.\d+)?)|((?:'(?:[^']|'')+'|[A-Z_][A-Z0-9_.]*)!)?\$?([A-Z]{1,3})\$?(\d+)(?![A-Z0-9_(])|([A-Z][A-Z0-9_.]*)|(<=|>=|<>|[-+*/^%(),:<>=]))/y

export function workbookValues(sheets: Sheet[]): (sheet: number, row: number, column: number) => FormulaValue | undefined {
  const done = new Map<string, FormulaValue | undefined>()
  const cell = (sheet: number, row: number, column: number): FormulaValue => {
    const value = sheets[sheet]!.rows[row]?.[column] ?? null
    if (value === null || typeof value !== 'object') return value
    const key = `${sheet}:${row}:${column}`
    if (done.has(key)) {
      const kept = done.get(key)
      if (kept === undefined) throw new Error('no value')
      return kept
    }
    done.set(key, undefined)
    const result = scalar(evaluate(value.formula, sheet))
    done.set(key, result)
    return result
  }
  const scalar = (value: Result): FormulaValue => {
    if (Array.isArray(value)) throw new Error('range')
    return value
  }
  const number = (value: Result): number => {
    const one = scalar(value)
    if (typeof one === 'string') throw new Error('text')
    return Number(one ?? 0)
  }
  const numbers = (values: Result[]): number[] => values.flatMap(value => Array.isArray(value) ? value.filter(one => typeof one === 'number') : [number(value)])
  const evaluate = (formula: string, home: number): Result => {
    const tokens: RegExpExecArray[] = []
    TOKEN.lastIndex = 0
    for (let at = 0; at < formula.trimEnd().length; at = TOKEN.lastIndex) {
      const token = TOKEN.exec(formula)
      if (!token) throw new Error('syntax')
      tokens.push(token)
    }
    let at = 0
    const mark = () => tokens[at]?.[6]
    const take = (wanted: string) => { if (mark() !== wanted) throw new Error('syntax'); at++ }
    const place = (token: RegExpExecArray) => {
      const name = token[2]?.slice(0, -1).replace(/^'|'$/g, '').replaceAll("''", "'")
      const sheet = name === undefined ? home : sheets.findIndex(one => one.sheet.toUpperCase() === name)
      if (sheet < 0) throw new Error('sheet')
      return { sheet, row: Number(token[4]) - 1, column: [...token[3]!].reduce((n, letter) => n * 26 + letter.charCodeAt(0) - 64, 0) - 1 }
    }
    const primary = (): Result => {
      const token = tokens[at++]
      if (!token) throw new Error('syntax')
      if (token[1]) return Number(token[1])
      if (token[3]) {
        const from = place(token)
        if (mark() !== ':') return cell(from.sheet, from.row, from.column)
        at++
        const end = tokens[at++]
        if (!end?.[3]) throw new Error('syntax')
        const to = place(end), values: FormulaValue[] = []
        for (let row = Math.min(from.row, to.row); row <= Math.max(from.row, to.row); row++) {
          for (let column = Math.min(from.column, to.column); column <= Math.max(from.column, to.column); column++) values.push(cell(from.sheet, row, column))
        }
        return values
      }
      if (token[5]) {
        if (token[5] === 'TRUE' || token[5] === 'FALSE') return token[5] === 'TRUE'
        take('(')
        const args: Result[] = []
        if (mark() !== ')') do args.push(compare()); while (mark() === ',' && ++at)
        take(')')
        return call(token[5], args)
      }
      if (token[6] === '(') { const inner = compare(); take(')'); return inner }
      if (token[6] === '-') return -number(primary())
      if (token[6] === '+') return number(primary())
      throw new Error('syntax')
    }
    const percent = (): Result => { let value = primary(); while (mark() === '%') { at++; value = number(value) / 100 } return value }
    const binary = (next: () => Result, marks: string[], apply: (mark: string, left: Result, right: Result) => Result) => (): Result => {
      let left = next()
      for (let found = mark(); found !== undefined && marks.includes(found); found = mark()) { at++; left = apply(found, left, next()) }
      return left
    }
    const power = binary(percent, ['^'], (_, left, right) => number(left) ** number(right))
    const term = binary(power, ['*', '/'], (found, left, right) => {
      if (found === '*') return number(left) * number(right)
      if (number(right) === 0) throw new Error('zero')
      return number(left) / number(right)
    })
    const sum = binary(term, ['+', '-'], (found, left, right) => found === '+' ? number(left) + number(right) : number(left) - number(right))
    const compare: () => Result = binary(sum, ['=', '<>', '<', '>', '<=', '>='], (found, left, right) => {
      const a = scalar(left) ?? 0, b = scalar(right) ?? 0
      return found === '=' ? a === b : found === '<>' ? a !== b : found === '<' ? a < b : found === '>' ? a > b : found === '<=' ? a <= b : a >= b
    })
    const result = compare()
    if (at !== tokens.length) throw new Error('syntax')
    return result
  }
  const call = (name: string, args: Result[]): Result => {
    const same = (value: FormulaValue, wanted: FormulaValue): boolean => typeof value === 'string' && typeof wanted === 'string' ? value.toUpperCase() === wanted.toUpperCase() : value === wanted
    if (name === 'SUMIF' || name === 'COUNTIF') {
      const [range, wanted, added = range] = args
      if (!Array.isArray(range) || !Array.isArray(added) || added.length !== range.length || wanted === undefined) throw new Error('range')
      const hits = added.filter((_, at) => same(range[at]!, scalar(wanted)))
      return name === 'COUNTIF' ? hits.length : hits.reduce<number>((sum, value) => typeof value === 'number' ? sum + value : sum, 0)
    }
    const list = numbers(args), round = (mode: (value: number) => number) => {
      const scale = 10 ** number(args[1] ?? 0)
      return mode(number(args[0] ?? null) * scale) / scale
    }
    if (name === 'SUM') return list.reduce((a, b) => a + b, 0)
    if (name === 'COUNT') return list.length
    if (name === 'COUNTA') return args.flat().filter(one => one !== null).length
    if (name === 'MIN' || name === 'MAX') return list.length ? Math[name === 'MIN' ? 'min' : 'max'](...list) : 0
    if (name === 'AVERAGE') { if (!list.length) throw new Error('zero'); return list.reduce((a, b) => a + b, 0) / list.length }
    if (name === 'IF') return number(args[0] ?? null) ? args[1] ?? true : args[2] ?? false
    if (name === 'AND') return list.every(Boolean)
    if (name === 'OR') return list.some(Boolean)
    if (name === 'NOT') return !number(args[0] ?? null)
    if (name === 'ABS') return Math.abs(number(args[0] ?? null))
    if (name === 'ROUND') return round(Math.round)
    if (name === 'ROUNDUP') return round(value => Math.sign(value) * Math.ceil(Math.abs(value)))
    if (name === 'ROUNDDOWN') return round(Math.trunc)
    throw new Error('function')
  }
  return (sheet, row, column) => {
    try {
      const value = cell(sheet, row, column)
      return typeof value === 'number' && !Number.isFinite(value) ? undefined : value
    } catch {
      return undefined
    }
  }
}
