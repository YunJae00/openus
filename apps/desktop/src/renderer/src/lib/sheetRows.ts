export function sheetRows(text: string, tab: boolean): string[][] {
  const mark = tab ? '\t' : ',', rows: string[][] = []
  let row: string[] = [], cell = '', quoted = false
  for (let at = text.startsWith('\uFEFF') ? 1 : 0; at < text.length; at++) {
    const sign = text[at]!
    if (quoted) {
      if (sign !== '"') cell += sign
      else if (text[at + 1] === '"') { cell += '"'; at++ }
      else quoted = false
    } else if (sign === '"' && !cell) quoted = true
    else if (sign === mark) { row.push(cell); cell = '' }
    else if (sign === '\n' || sign === '\r') {
      if (sign === '\r' && text[at + 1] === '\n') at++
      rows.push([...row, cell])
      row = []
      cell = ''
    } else cell += sign
  }
  return [...rows, [...row, cell]].filter(one => one.some(Boolean))
}
