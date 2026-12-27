import { expect, it } from 'vitest'
import { laneWaits, laneWorks, onWorking } from '../src/main/work-pulse.js'

it('says work runs from the first lane to the last, once each way, and not while every lane waits for the person', () => {
  const said: boolean[] = []
  onWorking(on => said.push(on))
  expect(said).toEqual([false])
  const one = laneWorks('a'), again = laneWorks('a'), two = laneWorks('b')
  expect(said).toEqual([false, true])
  one(); one()
  const asks = laneWaits('a')
  expect(said).toEqual([false, true])
  two()
  expect(said).toEqual([false, true, false])
  asks()
  expect(said).toEqual([false, true, false, true])
  again()
  expect(said).toEqual([false, true, false, true, false])
  const late = laneWorks('c')
  onWorking(on => said.push(on))
  expect(said.at(-1)).toBe(true)
  late()
  expect(said.at(-1)).toBe(false)
})
