const NOT_PROSE = /`[^`]*`|\[[^\]]*\]\([^)]*\)|https?:\/\/\S+|"[^"]*"|“[^”]*”|「[^」]*」|『[^』]*』|^[ \t]*(?:[-*|#>]|\d+[.)]).*$/gm
const PIECE_END = /\n\s*\n|(?<=[.!?])\s+/
const LATIN_ALONE = 4
const LATIN_AMONG_KOREAN = 5
const ENGLISH_RUN = /(?<![A-Za-z'’])[a-z]+(?: +[a-z]+){2}(?![A-Za-z'’가-힣])/
const SENTENCE_HEAD = /(?<=^|\n|[.!?] )[\s*_(]*([A-Z][a-z]+ +[a-z]{4,})(?![A-Za-z가-힣]| +[A-Za-z])/g
const HEAD_WORD = /(?<=^|\n|[.!?] )[\s*_(]*([A-Z][a-z]+),? +(?=[가-힣])/g
const LINKED_OR_QUOTED = /`[^`]*`|\[[^\]]*\]\([^)]*\)|"[^"]*"|“[^”]*”|「[^」]*」|『[^』]*』/g
const OTHER_SCRIPT = /(?<=[가-힣])[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]{2,}|[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]{2,}(?=[가-힣])/gu
const LONE_WORD = /(?<![^\s(,])(?<![A-Za-z][.,]? +)[a-z]{4,}(?= +[^\sA-Za-z]|[),]|[.!?]?(?:\n|$))/g

const LATIN_RUN = /[A-Za-z]+(?:\s+[A-Za-z]+){3}/
export const latinRun = (piece: string): boolean => LATIN_RUN.test(piece)

export function mostlyLatin(piece: string): boolean {
  const words = piece.split(/[\s,;:]+/), korean = words.filter(word => /[가-힣]/.test(word)).length, latin = words.filter(word => /[A-Za-z]/.test(word) && !/[가-힣]/.test(word)).length
  return latin > korean && latin >= (korean ? LATIN_AMONG_KOREAN : LATIN_ALONE)
}

export function readsKorean(text: string): boolean {
  const prose = text.replace(NOT_PROSE, ' ')
  return /[가-힣]/.test(text) && ![prose, ...prose.split(PIECE_END)].some(mostlyLatin)
}

export function strayIn(text: string, given = ''): string | undefined {
  const prose = text.replace(NOT_PROSE, ' ')
  const strays = [...[...prose.matchAll(SENTENCE_HEAD), ...prose.matchAll(HEAD_WORD)].map(found => found[1]!), ...prose.match(LONE_WORD) ?? [], ...text.replace(LINKED_OR_QUOTED, ' ').match(OTHER_SCRIPT) ?? []]
  return ENGLISH_RUN.exec(prose)?.[0] ?? strays.find(word => !given.toLowerCase().includes(word.toLowerCase()))
}

export function readsIn(text: string, language: string, given = ''): boolean {
  return language === 'Korean' ? readsKorean(text) && !strayIn(text, given) : language !== 'English' || !/(?:[가-힣]+[\s,;:]+){3}[가-힣]/.test(text)
}
