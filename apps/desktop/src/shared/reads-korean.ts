const NOT_PROSE = /`[^`]*`|\[[^\]]*\]\([^)]*\)|https?:\/\/\S+|"[^"]*"|“[^”]*”|「[^」]*」|『[^』]*』|^[ \t]*(?:[-*|#>]|\d+[.)]).*$/gm
const PIECE_END = /\n\s*\n|(?<=[.!?])\s+/
const PIECE_ENDS = /\n\s*\n|(?<=[.!?:])\s+/g
const LATIN_ALONE = 4
const LATIN_AMONG_KOREAN = 5
const ENGLISH_RUN = /(?<![A-Za-z'’])[a-z]+(?: +[a-z]+){2}(?![A-Za-z'’가-힣])/
const SENTENCE_HEAD = /(?<=^|\n|[.!?] )[\s*_(]*([A-Z][a-z]+ +[a-z]{4,})(?![A-Za-z가-힣]| +[A-Za-z])/g
const HEAD_WORD = /(?<=^|\n|[.!?] )[\s*_(]*([A-Z][a-z]+),? +(?=[가-힣])/g
const LINKED_OR_QUOTED = /`[^`]*`|\[[^\]]*\]\([^)]*\)|"[^"]*"|“[^”]*”|「[^」]*」|『[^』]*』/g
const OTHER_SCRIPT = /(?<=[가-힣])[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]{2,}|[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]{2,}(?=[가-힣])/gu
const OPENING_QUOTE = /^(?:[ \t]*>.*(?:\n|$)|[ \t]*\n)+/
const LONE_WORD = /(?<![^\s(,])(?<![A-Za-z][.,]? +)[a-z]{4,}(?= +[^\sA-Za-z]|[),]|[.!?]?(?:\n|$))/g

function mostlyLatin(piece: string): boolean {
  const words = piece.split(/[\s,;:]+/), korean = words.filter(word => /[가-힣]/.test(word)).length, latin = words.filter(word => /[A-Za-z]/.test(word) && !/[가-힣]/.test(word)).length
  return latin > korean && latin >= (korean ? LATIN_AMONG_KOREAN : LATIN_ALONE)
}

export function readsKorean(text: string): boolean {
  const prose = text.replace(NOT_PROSE, ' ')
  return /[가-힣]/.test(text) && ![prose, ...prose.split(PIECE_END)].some(mostlyLatin)
}

export const quoteOpened = (text: string): string => text.replace(OPENING_QUOTE, lines => lines.replace(/^[ \t]*>[ \t]?/gm, ''))

export function latinOpening(text: string): string {
  let at = 0
  for (const end of text.matchAll(PIECE_ENDS)) {
    if (/[가-힣]/.test(text.slice(at, end.index))) break
    at = end.index + end[0].length
  }
  return text.slice(0, at)
}

export function strayIn(text: string, given = '', returned = ''): string | undefined {
  const prose = text.replace(NOT_PROSE, ' ')
  const named = (word: string, where: string): boolean => where.toLowerCase().includes(word.toLowerCase())
  const strays = [...[...prose.matchAll(SENTENCE_HEAD), ...prose.matchAll(HEAD_WORD)].map(found => found[1]!), ...text.replace(LINKED_OR_QUOTED, ' ').match(OTHER_SCRIPT) ?? []]
  return ENGLISH_RUN.exec(prose)?.[0] ?? strays.find(word => !named(word, given)) ?? prose.match(LONE_WORD)?.find(word => !named(word, given) && !named(word, returned))
}

export function readsIn(text: string, language: string, given = '', returned = ''): boolean {
  return language === 'Korean' ? readsKorean(text) && !strayIn(text, given, returned) : language !== 'English' || !/(?:[가-힣]+[\s,;:]+){3}[가-힣]/.test(text)
}
