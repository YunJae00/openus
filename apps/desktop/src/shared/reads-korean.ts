const NOT_PROSE = /`[^`]*`|\[[^\]]*\]\([^)]*\)|https?:\/\/\S+|"[^"]*"|“[^”]*”|「[^」]*」|『[^』]*』|^[ \t]*(?:[-*|#>]|\d+[.)]).*$/gm
const PIECE_END = /\n\s*\n|(?<=[.!?])\s+/
const LATIN_ALONE = 4
const LATIN_AMONG_KOREAN = 5
const ENGLISH_RUN = /(?<![A-Za-z'’])[a-z]+(?: +[a-z]+){2}(?![A-Za-z'’가-힣])/
const LONE_WORD = /(?<![^\s(,])(?<![A-Za-z][.,]? +)[a-z]{4,}(?= +[^\sA-Za-z]|[),]|[.!?]?(?:\n|$))/g

function mostlyLatin(piece: string): boolean {
  const words = piece.split(/[\s,;:]+/), korean = words.filter(word => /[가-힣]/.test(word)).length, latin = words.filter(word => /[A-Za-z]/.test(word) && !/[가-힣]/.test(word)).length
  return latin > korean && latin >= (korean ? LATIN_AMONG_KOREAN : LATIN_ALONE)
}

export function readsKorean(text: string): boolean {
  const prose = text.replace(NOT_PROSE, ' ')
  return /[가-힣]/.test(text) && ![prose, ...prose.split(PIECE_END)].some(mostlyLatin)
}

export function strayIn(text: string, given = ''): string | undefined {
  const prose = text.replace(NOT_PROSE, ' ')
  return ENGLISH_RUN.exec(prose)?.[0] ?? prose.match(LONE_WORD)?.find(word => !given.toLowerCase().includes(word))
}

export function readsIn(text: string, language: string, given = ''): boolean {
  return language === 'Korean' ? readsKorean(text) && !strayIn(text, given) : language !== 'English' || !/(?:[가-힣]+[\s,;:]+){3}[가-힣]/.test(text)
}
