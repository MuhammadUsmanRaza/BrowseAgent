// Builds the compact page snapshot. Runs inside the web page, in Chrome's isolated world:
// we share the DOM with the page, but the page cannot see or change our variables.
import type { Snapshot, SnapshotElement } from '../agent/types'

const MAX_ELEMENTS = 300 // same limits as the backend (app/agent/models.py)
const MAX_NAME = 200

const INTERACTIVE = [
  'a[href]', 'button', 'input', 'select', 'textarea', 'summary', '[contenteditable="true"]',
  '[role=button]', '[role=link]', '[role=tab]', '[role=menuitem]', '[role=checkbox]',
  '[role=radio]', '[role=switch]', '[role=option]',
].join(',') // prettier-ignore

// id -> element of the latest snapshot. This map, not the data attribute, decides what gets
// clicked: the page could move our attribute to a different button.
let known = new Map<number, { element: HTMLElement; described: SnapshotElement }>()

const clean = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim()

function isVisible(element: HTMLElement): boolean {
  const box = element.getBoundingClientRect()
  return box.width > 0 && box.height > 0 && element.checkVisibility({ visibilityProperty: true })
}

function nameOf(element: HTMLElement): string {
  const labelledBy = element.getAttribute('aria-labelledby')?.split(/\s+/) ?? []
  const labels = 'labels' in element ? (element.labels as NodeListOf<HTMLLabelElement> | null) : null
  const isButtonInput =
    element instanceof HTMLInputElement && ['submit', 'button', 'reset'].includes(element.type)
  const candidates = [
    labelledBy.map((id) => document.getElementById(id)?.textContent).join(' '),
    element.getAttribute('aria-label'),
    // A typed-in value is private, so `value` is read only where it is the button's caption.
    isButtonInput ? element.value || element.type : '',
    labels ? [...labels].map((label) => label.innerText).join(' ') : '',
    element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement || element.isContentEditable
      ? ''
      : element.innerText,
    element.querySelector('img[alt]')?.getAttribute('alt'),
    element.getAttribute('alt'),
    element.getAttribute('placeholder'),
    element.getAttribute('title'),
    element.getAttribute('name'),
  ]
  let name = candidates.map(clean).find(Boolean) ?? ''
  if (element instanceof HTMLSelectElement) {
    name += ` (options: ${[...element.options].map((option) => clean(option.label)).join(', ')})`
  }
  return name.slice(0, MAX_NAME)
}

function submitsForm(element: HTMLElement): boolean {
  // A click inside a button (<button><span role=button>) submits too, so look outwards.
  const control = element.closest('button, input')
  if (!(control instanceof HTMLButtonElement || control instanceof HTMLInputElement)) return false
  return control.form !== null && (control.type === 'submit' || control.type === 'image')
}

export function describe(element: HTMLElement, id: number): SnapshotElement {
  const link = element.closest('a[href]')
  return {
    id,
    role: (element.getAttribute('role') ?? element.tagName.toLowerCase()).slice(0, 40),
    name: nameOf(element),
    type: element instanceof HTMLInputElement ? element.type : null,
    href: link instanceof HTMLAnchorElement ? link.href.slice(0, 2000) : null,
    submits_form: submitsForm(element),
    autocomplete: element.getAttribute('autocomplete')?.slice(0, 200) ?? null,
    search: element.closest('search, [role=search]') !== null,
  }
}

/** Interactive elements of the document and of open shadow roots, in page order. */
function findInteractive(root: Document | ShadowRoot): HTMLElement[] {
  const found: HTMLElement[] = []
  for (const element of root.querySelectorAll('*')) {
    if (element instanceof HTMLElement && element.matches(INTERACTIVE)) found.push(element)
    if (element.shadowRoot) found.push(...findInteractive(element.shadowRoot))
  }
  return found
}

function inViewport(element: HTMLElement): boolean {
  const box = element.getBoundingClientRect()
  return box.bottom > 0 && box.top < innerHeight
}

export function takeSnapshot(maxTextChars: number): Snapshot {
  for (const { element } of known.values()) element.removeAttribute('data-browseagent-id')
  const usable = findInteractive(document).filter(
    (element) =>
      isVisible(element) &&
      !element.matches(':disabled, [aria-disabled=true], input[type=hidden], input[type=file]'),
  )
  // If there are too many, what the user can see right now matters most.
  const chosen =
    usable.length <= MAX_ELEMENTS
      ? usable
      : [...usable.filter(inViewport), ...usable.filter((e) => !inViewport(e))].slice(0, MAX_ELEMENTS)

  known = new Map()
  chosen.forEach((element, index) => {
    const id = index + 1
    element.setAttribute('data-browseagent-id', String(id)) // only to help debugging
    known.set(id, { element, described: describe(element, id) })
  })

  const main = document.querySelector<HTMLElement>('main, [role=main]')
  let text = (main && clean(main.innerText).length > 200 ? main : document.body)?.innerText ?? ''
  text = text.replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim()
  if (text.length > maxTextChars) {
    text = `${text.slice(0, maxTextChars)}\n[CUT: the page has ${text.length} characters]`
  }
  return {
    url: location.href.slice(0, 4000),
    title: document.title.slice(0, 500),
    text,
    elements: [...known.values()].map((entry) => entry.described),
  }
}

/** Finds the element again and checks that it still is what the model and the user saw. */
export function resolveElement(id: number): HTMLElement {
  const entry = known.get(id)
  if (!entry) throw new Error(`There is no element [${id}] in the latest snapshot.`)
  const { element, described } = entry
  if (!element.isConnected || !isVisible(element)) {
    throw new Error(`Element [${id}] is no longer on the page.`)
  }
  if (JSON.stringify(describe(element, id)) !== JSON.stringify(described)) {
    throw new Error(`Element [${id}] has changed since the snapshot.`)
  }
  return element
}
