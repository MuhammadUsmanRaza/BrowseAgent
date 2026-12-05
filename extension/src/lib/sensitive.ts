// Fields the agent must never fill, and text it must never type. The backend refuses these
// first (backend/app/agent/detect.py); the content script checks again on the real element.

const SECRET_AUTOCOMPLETE = /\b(cc-[a-z-]+|one-time-code|current-password|new-password)\b/
const SECRET_NAME = new RegExp(
  [
    'pass(word|wort|code|phrase)', '\\bpin\\b', 'card\\s*(number|no\\b|#)', 'credit\\s*card',
    'debit\\s*card', '\\bcvv', '\\bcvc', '\\bcsc\\b', 'security\\s*code', 'expir(y|ation)',
    'one[-\\s]?time', '\\botp\\b', 'verification\\s*code', 'auth(entication)?\\s*code', '2fa',
    'two[-\\s]?factor',
  ].join('|'),
  'i',
) // prettier-ignore

export interface FieldFacts {
  type: string | null
  autocomplete: string | null
  name: string
}

export function isSecretField({ type, autocomplete, name }: FieldFacts): boolean {
  return (
    (type ?? '').toLowerCase() === 'password' ||
    SECRET_AUTOCOMPLETE.test((autocomplete ?? '').toLowerCase()) ||
    SECRET_NAME.test(name)
  )
}

/** 13 to 19 digits (spaces and dashes allowed) that pass the Luhn check. */
export function looksLikeCardNumber(text: string): boolean {
  const digits = text.replace(/[\s-]/g, '')
  if (!/^\d{13,19}$/.test(digits)) return false
  let total = 0
  ;[...digits].reverse().forEach((char, i) => {
    let digit = Number(char)
    if (i % 2) digit = digit > 4 ? digit * 2 - 9 : digit * 2
    total += digit
  })
  return total % 10 === 0
}
