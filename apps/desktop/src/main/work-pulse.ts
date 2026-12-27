const working = new Map<string, number>()
const resting = new Map<string, number>()
let listener: (on: boolean) => void = () => undefined
let told = false

function tell(): void {
  const on = [...working.keys()].some(lane => !resting.has(lane))
  if (on === told) return
  told = on
  listener(on)
}

function hold(lanes: Map<string, number>, lane: string): () => void {
  lanes.set(lane, (lanes.get(lane) ?? 0) + 1)
  tell()
  let held = true
  return () => {
    if (!held) return
    held = false
    const left = lanes.get(lane)! - 1
    if (left) lanes.set(lane, left); else lanes.delete(lane)
    tell()
  }
}

export const laneWorks = (lane: string): (() => void) => hold(working, lane)
export const laneWaits = (lane: string): (() => void) => hold(resting, lane)

export function onWorking(next: (on: boolean) => void): void {
  listener = next
  next(told)
}
