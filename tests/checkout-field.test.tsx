import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement, Fragment } from 'react'
import Field from '@/components/catalog/CheckoutField'

// Form controls in rendered HTML that a screen reader would announce with no
// name: no aria-label/aria-labelledby, not wrapped in a <label>, and no
// <label for> pointing at their id. Static-markup check (no DOM needed).
function unlabeledControls(html: string): string[] {
  const forIds = new Set([...html.matchAll(/<label[^>]*\sfor="([^"]+)"/g)].map((m) => m[1]))
  const out: string[] = []
  const re = /<(input|select|textarea)\b([^>]*)>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(html))) {
    const attrs = m[2]
    if (/\stype="(hidden|submit|button)"/.test(attrs)) continue
    if (/\saria-label(ledby)?="[^"]+"/.test(attrs)) continue
    const id = attrs.match(/\sid="([^"]+)"/)?.[1]
    if (id && forIds.has(id)) continue
    const before = html.slice(0, m.index)
    if (before.lastIndexOf('<label') > before.lastIndexOf('</label>')) continue // wrapped
    out.push(m[0])
  }
  return out
}

const noop = () => {}

describe('unlabeledControls', () => {
  it('flags the old checkout markup: a label beside the input, not tied to it', () => {
    expect(unlabeledControls('<div><label class="x">Name *</label><input type="text" value=""/></div>')).toHaveLength(1)
  })
  it('accepts for/id, wrapping labels and aria-label', () => {
    expect(unlabeledControls('<label for="a">A</label><input id="a"/>')).toEqual([])
    expect(unlabeledControls('<label>B <input/></label>')).toEqual([])
    expect(unlabeledControls('<input aria-label="C"/>')).toEqual([])
  })
})

describe('checkout Field', () => {
  const html = renderToStaticMarkup(
    createElement(
      Fragment,
      null,
      createElement(Field, { label: 'Name *', value: '', onChange: noop, required: true, autoComplete: 'name' }),
      createElement(Field, { label: 'Email *', type: 'email', value: '', onChange: noop, autoComplete: 'email' }),
      createElement(Field, { label: 'City *', value: '', onChange: noop }),
    ),
  )

  it('ties every label to its own input', () => {
    expect(unlabeledControls(html)).toEqual([])
    const ids = [...html.matchAll(/<input[^>]*\sid="([^"]+)"/g)].map((m) => m[1])
    expect(new Set(ids).size).toBe(3)
  })

  it('passes autofill hints through', () => {
    expect(html).toMatch(/autocomplete="name"/i)
    expect(html).toMatch(/autocomplete="email"/i)
  })
})
