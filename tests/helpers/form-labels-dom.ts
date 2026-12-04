// DOM helpers for "every form field has a name" tests (run under happy-dom:
// put `// @vitest-environment happy-dom` at the top of the test file).
import { act, createElement, type ComponentType } from 'react'
import { createRoot, type Root } from 'react-dom/client'

// Let React know it's running under a test harness so act() works quietly.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** Visible form controls a screen reader would announce with no name. */
export function unlabeledControls(root: ParentNode): string[] {
  const out: string[] = []
  for (const el of root.querySelectorAll('input, select, textarea')) {
    const type = el.getAttribute('type')
    if (type === 'hidden' || type === 'submit' || type === 'button') continue
    // display:none (Tailwind `hidden`) is never announced; a visible button
    // opens it. (A <label>-wrapped hidden file input is the keyboard trap
    // noted in docs/memory, but that's a keyboard issue, not a naming one.)
    if (el.closest('.hidden, [hidden], [aria-hidden="true"]')) continue
    if (el.getAttribute('aria-label')?.trim() || el.getAttribute('aria-labelledby')) continue
    if (el.closest('label')) continue
    const id = el.getAttribute('id')
    if (id && root.querySelector(`label[for="${CSS.escape(id)}"]`)) continue
    out.push(el.outerHTML.slice(0, 160))
  }
  return out
}

export async function render<P extends object>(component: ComponentType<P>, props: P): Promise<{ container: HTMLElement; root: Root }> {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => root.render(createElement(component, props)))
  return { container, root }
}

// Buttons that open a form or put a row into edit mode. Never Save/Delete/
// Cancel/Sign out: those would act (fetch is stubbed anyway) or close the form.
const OPENERS = /^(\+ ?)?(add|edit|adjust|new|create|change|rename|invite)\b/i
const NEVER = /save|delete|remove|cancel|sign out|deactivate|ban|reset/i

/** Click every opener once (re-scanning after each click), so every form renders. */
export async function openEverything(container: HTMLElement, extraOpeners?: RegExp): Promise<string[]> {
  const clicked = new Set<string>()
  for (let round = 0; round < 10; round++) {
    const next = [...container.querySelectorAll('button')].find((b) => {
      const text = (b.textContent ?? '').trim()
      const key = `${text}|${b.getAttribute('aria-label') ?? ''}`
      const opener = OPENERS.test(text) || (extraOpeners?.test(text) ?? false)
      return opener && !NEVER.test(text) && !clicked.has(key) && !b.hasAttribute('disabled')
    })
    if (!next) break
    clicked.add(`${(next.textContent ?? '').trim()}|${next.getAttribute('aria-label') ?? ''}`)
    await act(async () => next.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  }
  return [...clicked].map((k) => k.split('|')[0])
}
