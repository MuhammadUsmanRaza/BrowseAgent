import { expect, it } from 'vitest'
import { isSecretField, looksLikeCardNumber } from './sensitive'

const field = (change: Partial<Parameters<typeof isSecretField>[0]>) => ({
  type: 'text', autocomplete: null, name: 'Notes', ...change,
}) // prettier-ignore

// Same cases as backend/tests/test_policy.py, so the two copies cannot drift apart unnoticed.
it.each([
  { type: 'password', name: 'Anything' },
  { type: 'PASSWORD' },
  { autocomplete: 'current-password' },
  { autocomplete: 'new-password' },
  { autocomplete: 'cc-number' },
  { autocomplete: 'billing cc-csc' },
  { autocomplete: 'one-time-code' },
  { name: 'Card number' },
  { name: 'Credit card' },
  { name: 'CVV' },
  { name: 'Security code' },
  { name: 'Expiry date' },
  { name: 'Enter your one-time code' },
  { name: 'OTP' },
  { name: 'Verification code' },
  { name: 'Two-factor code' },
  { name: 'PIN' },
  { name: 'Passcode' },
])('refuses %o', (change) => {
  expect(isSecretField(field(change))).toBe(true)
})

it.each([{ name: 'Email', type: 'email' }, { name: 'Spinner' }, { name: 'Search' }, {}])('allows %o', (change) => {
  expect(isSecretField(field(change))).toBe(false)
})

it.each(['4242 4242 4242 4242', '4111-1111-1111-1111', '378282246310005', '5555555555554444'])(
  'finds the card number %s',
  (text) => expect(looksLikeCardNumber(text)).toBe(true),
)

it.each(['4242 4242 4242 4241', '12345', '+1 415 555 0100', '2024-01-01', ''])('%s is no card number', (text) => {
  expect(looksLikeCardNumber(text)).toBe(false)
})
