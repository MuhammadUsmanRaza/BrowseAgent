// Entry point of the content script. The service worker injects this file only into the tab of
// a running task, and then calls the functions below.
import type { Action, Snapshot } from '../agent/types'
import { isSecretField, looksLikeCardNumber } from '../lib/sensitive'
import { describe, resolveElement, takeSnapshot } from './snapshot'

function typeInto(element: HTMLElement, text: string): void {
  // Never, whatever the model or the user asks. The backend refuses first; this looks at the
  // real field once more, right before typing.
  if (isSecretField(describe(element, 0)) || looksLikeCardNumber(text)) {
    throw new Error('BrowseAgent never types passwords, card data or one-time codes.')
  }
  element.focus()
  if (element instanceof HTMLSelectElement) {
    const wanted = text.trim().toLowerCase()
    const option = [...element.options].find((o) => o.label.trim().toLowerCase() === wanted)
    if (!option) throw new Error(`The list has no option "${text}".`)
    element.value = option.value
  } else if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    if (['checkbox', 'radio', 'submit', 'button', 'reset', 'image'].includes((element as HTMLInputElement).type)) {
      throw new Error('This element does not take text. Use click.')
    }
    if (element.readOnly) throw new Error('This field is read-only.')
    // React replaces the `value` setter on its inputs; the original setter is what a real
    // key press would go through.
    const proto = element instanceof HTMLInputElement ? HTMLInputElement : HTMLTextAreaElement
    Object.getOwnPropertyDescriptor(proto.prototype, 'value')!.set!.call(element, text)
    if (text && element.value === '') throw new Error('The field did not accept this text.')
  } else if (element.isContentEditable) {
    element.textContent = text
  } else {
    throw new Error('This element does not take text.')
  }
  element.dispatchEvent(new Event('input', { bubbles: true }))
  element.dispatchEvent(new Event('change', { bubbles: true }))
}

function click(element: HTMLElement): void {
  if (element instanceof HTMLInputElement && element.type === 'file') {
    throw new Error('Choosing files is not supported.')
  }
  // The agent works in one tab, so links that would open a new one stay here.
  const link = element.closest('a[target]')
  if (link) link.setAttribute('target', '_self')
  element.scrollIntoView({ block: 'center', behavior: 'instant' })
  element.click()
}

function execute(action: Action): { ok: boolean; error: string | null } {
  try {
    if (action.name === 'click') click(resolveElement(action.element_id))
    else if (action.name === 'type') typeInto(resolveElement(action.element_id), action.text)
    else if (action.name === 'scroll') {
      const distance = innerHeight * 0.85
      scrollBy({ top: action.direction === 'down' ? distance : -distance, behavior: 'instant' })
    } else throw new Error(`The page cannot perform "${action.name}".`)
    return { ok: true, error: null }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export interface ContentApi {
  takeSnapshot(maxTextChars: number): Snapshot
  execute(action: Action): { ok: boolean; error: string | null }
}

// Keep the first copy if the file is injected twice: it holds the element map.
const scope = globalThis as { __browseAgent?: ContentApi }
scope.__browseAgent ??= { takeSnapshot, execute }
