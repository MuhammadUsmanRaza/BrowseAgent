import { expect, it } from 'vitest'
import { checkSettings, parseSettings } from './settings'

it.each([
  ['', ''],
  ['1', '0.01'],
  ['50', '5'],
  ['15', '0.5'],
  [' 20 ', ' 1.25 '],
])('accepts steps %j and cost %j', (steps, cost) => {
  expect(checkSettings(steps, cost)).toBeNull()
})

it.each([
  ['0', ''],
  ['51', ''],
  ['2.5', ''],
  ['abc', ''],
  ['', '0'],
  ['', '5.01'],
  ['', '0.001'],
  ['', '-1'],
  ['', '1e1'],
])('refuses steps %j and cost %j', (steps, cost) => {
  expect(checkSettings(steps, cost)).toMatch(/must be/)
})

it('turns the form into settings', () => {
  expect(parseSettings('', '')).toEqual({ maxSteps: null, maxCostUsd: null })
  expect(parseSettings('20', '0.5')).toEqual({ maxSteps: 20, maxCostUsd: '0.50' })
})
