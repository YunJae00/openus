import { useLayoutEffect, useRef, useState } from 'react'
import { useWebPane, webPane } from './webPane.js'

export function compactBrowser(width: number, height: number): boolean {
  return width < 980 || height < 560
}

export const CHAT_LEAST = 380
export function narrowRoom(width: number, panelLeast: number): boolean {
  return width < CHAT_LEAST + panelLeast
}

export function useCompactBrowser(lane: string, panelLeast: number) {
  const host = useRef<HTMLElement>(null)
  const [narrow, setNarrow] = useState(false)
  useLayoutEffect(() => {
    const element = host.current
    if (!element) return
    const measure = () => {
      const bounds = element.getBoundingClientRect()
      webPane.resize(lane, compactBrowser(bounds.width, bounds.height))
      setNarrow(narrowRoom(bounds.width, panelLeast))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [lane, panelLeast])
  return { compact: useWebPane(lane).compact, narrow, host }
}
