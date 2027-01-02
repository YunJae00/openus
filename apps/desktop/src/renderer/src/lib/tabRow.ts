import type { KeyboardEvent } from 'react'

export function moveTab(event: KeyboardEvent<HTMLElement>): void {
  if (event.altKey || event.metaKey || event.ctrlKey || event.nativeEvent.isComposing) return
  const tabs = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]:enabled')]
  const at = tabs.findIndex(tab => tab === event.target)
  if (at < 0) return
  const next = { ArrowLeft: (at + tabs.length - 1) % tabs.length, ArrowRight: (at + 1) % tabs.length, Home: 0, End: tabs.length - 1 }
  const index = next[event.key as keyof typeof next]
  if (typeof index !== 'number') return
  event.preventDefault()
  tabs[index]!.focus()
  tabs[index]!.click()
}

export function keepTabInView(tab: HTMLElement | null): void {
  tab?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}
