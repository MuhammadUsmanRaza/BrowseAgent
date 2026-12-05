import { expect, it } from 'vitest'
import { findConfigProblem } from './config-check'

const legacyKey = (role: string) => `e30.${btoa(JSON.stringify({ role }))}.sig`

it('accepts public keys', () => {
  expect(findConfigProblem('sb_publishable_abc')).toBeNull()
  expect(findConfigProblem(legacyKey('anon'))).toBeNull()
})

it('rejects secret keys', () => {
  expect(findConfigProblem('sb_secret_abc')).toContain('SECRET')
  expect(findConfigProblem(legacyKey('service_role'))).toContain('SECRET')
})

it('rejects a malformed key', () => {
  expect(findConfigProblem('a.%%%.c')).toContain('not a valid key')
})
