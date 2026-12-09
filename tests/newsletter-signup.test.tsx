// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { render, unlabeledControls } from './helpers/form-labels-dom'

// The footer's "New arrivals by email" form (components/catalog/NewsletterSignup.tsx).

const { default: NewsletterSignup } = await import('../components/catalog/NewsletterSignup')

let calls: { url: string; body: Record<string, unknown> }[] = []
let reply: { status: number; body: unknown } = { status: 200, body: { ok: true } }
beforeEach(() => {
  calls = []
  reply = { status: 200, body: { ok: true } }
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init?.body)) })
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { 'Content-Type': 'application/json' } })
  }))
})
afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

async function fillAndSubmit(container: HTMLElement, email: string) {
  const input = container.querySelector<HTMLInputElement>('#newsletter-email')!
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    set.call(input, email)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => {
    container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await new Promise((r) => setTimeout(r, 0))
  })
}

describe('NewsletterSignup', () => {
  it('every control is labelled, and the honeypot is hidden from people', async () => {
    const { container } = await render(NewsletterSignup, {})
    expect(unlabeledControls(container)).toEqual([])
    const trap = container.querySelector('input[name="website"]')!
    expect(trap.closest('[aria-hidden="true"]')).not.toBeNull()
    expect(trap.getAttribute('tabindex')).toBe('-1')
  })

  it('sends the email (honeypot empty) and thanks them', async () => {
    const { container } = await render(NewsletterSignup, {})
    await fillAndSubmit(container, 'pat@shop.com')
    expect(calls).toEqual([{ url: '/api/newsletter', body: { email: 'pat@shop.com', website: '' } }])
    expect(container.querySelector('[role="status"]')?.textContent).toMatch(/on the list/)
  })

  it('shows the server error and keeps the form', async () => {
    reply = { status: 429, body: { error: 'Too many tries from this connection. Please try again later.' } }
    const { container } = await render(NewsletterSignup, {})
    await fillAndSubmit(container, 'pat@shop.com')
    expect(container.querySelector('[role="alert"]')?.textContent).toMatch(/Too many tries/)
    expect(container.querySelector('form')).not.toBeNull()
  })
})
