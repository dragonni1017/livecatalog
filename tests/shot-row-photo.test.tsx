// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { render, unlabeledControls } from './helpers/form-labels-dom'

// "Add photo" on /admin/photo-shot-list rows: signs SKU, SKU-2.. ids, uploads
// browser-direct to Cloudinary, saves through /admin/api/cleanup/photos (with
// replace for a reshoot) and says whether the product is on the storefront now.

const { default: ShotRowPhoto } = await import('../components/admin/ShotRowPhoto')

type Call = { url: string; body: unknown }
let calls: Call[] = []
let saveReply: Record<string, unknown>
beforeEach(() => {
  calls = []
  saveReply = { updated: 1, skipped: [], failures: [], hiddenNow: [], shownNow: [{ id: 'p1', sku: 'AB1', name: 'Bear' }] }
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body instanceof FormData ? Object.fromEntries([...init.body.entries()].filter(([k]) => k !== 'file')) : init?.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ url, body })
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { 'Content-Type': 'application/json' } })
    if (url === '/admin/api/cleanup/photo-signature') {
      const ids = (body as { publicIds: string[] }).publicIds
      return json({ cloudName: 'demo', apiKey: 'k', timestamp: 1, signatures: Object.fromEntries(ids.map((i) => [i, `sig-${i}`])) })
    }
    if (url.startsWith('https://api.cloudinary.com/')) return json({ secure_url: `https://res.cloudinary.com/demo/image/upload/v1/${(body as { public_id: string }).public_id}.jpg` })
    if (url === '/admin/api/cleanup/photos') return json(saveReply)
    return new Response('{}', { status: 404 })
  }))
})
afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

const pick = async (container: HTMLElement, names: string[]) => {
  const input = container.querySelector('input[type="file"]') as HTMLInputElement
  const files = names.map((n) => new File(['x'], n, { type: 'image/jpeg' }))
  Object.defineProperty(input, 'files', { value: files, configurable: true })
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
}

describe('ShotRowPhoto', () => {
  it('uploads the main photo and extra views, saves them, and says it is on the storefront', async () => {
    const { container } = await render(ShotRowPhoto, { sku: 'AB1', reshoot: false })
    expect(unlabeledControls(container)).toEqual([])
    expect(container.textContent).toContain('Add photo for AB1')
    await pick(container, ['front.jpg', 'back.jpg'])
    expect(calls[0]).toEqual({ url: '/admin/api/cleanup/photo-signature', body: { publicIds: ['AB1', 'AB1-2'] } })
    expect(calls.filter((c) => c.url.startsWith('https://api.cloudinary.com/')).map((c) => (c.body as { public_id: string; signature: string })).map((b) => [b.public_id, b.signature])).toEqual([['AB1', 'sig-AB1'], ['AB1-2', 'sig-AB1-2']])
    expect(calls.at(-1)).toEqual({
      url: '/admin/api/cleanup/photos',
      body: { items: [{ sku: 'AB1', urls: ['https://res.cloudinary.com/demo/image/upload/v1/AB1.jpg', 'https://res.cloudinary.com/demo/image/upload/v1/AB1-2.jpg'] }], replace: false },
    })
    expect(container.textContent).toContain('2 photos saved. On the storefront now.')
    expect(container.querySelector('input[type="file"]')).toBeNull()
  })

  it('a reshoot replaces, and says when it stays hidden', async () => {
    saveReply = { updated: 1, skipped: [], failures: [], hiddenNow: [{ id: 'p1', sku: 'AB1', name: 'Bear', priced: true }], shownNow: [] }
    const { container } = await render(ShotRowPhoto, { sku: 'AB1', reshoot: true })
    expect(container.textContent).toContain('Replace photo')
    await pick(container, ['new.jpg'])
    expect((calls.at(-1)?.body as { replace: boolean }).replace).toBe(true)
    expect(container.textContent).toContain('Photo saved. Still hidden: it was hidden by hand.')
  })

  it('$0 products stay hidden until priced', async () => {
    saveReply = { updated: 1, skipped: [], failures: [], hiddenNow: [{ id: 'p1', sku: 'AB1', name: 'Bear', priced: false }], shownNow: [] }
    const { container } = await render(ShotRowPhoto, { sku: 'AB1', reshoot: false })
    await pick(container, ['a.jpg'])
    expect(container.textContent).toContain('Still hidden: no price yet.')
  })

  it('reports a refused signature and keeps the button', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'These are not product SKUs' }), { status: 400, headers: { 'Content-Type': 'application/json' } })))
    const { container } = await render(ShotRowPhoto, { sku: 'AB1', reshoot: false })
    await pick(container, ['a.jpg'])
    expect(container.textContent).toContain('These are not product SKUs')
    expect(container.querySelector('input[type="file"]')).not.toBeNull()
  })

  it('ignores non-image files', async () => {
    const { container } = await render(ShotRowPhoto, { sku: 'AB1', reshoot: false })
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    Object.defineProperty(input, 'files', { value: [new File(['x'], 'notes.txt', { type: 'text/plain' })], configurable: true })
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
    expect(calls).toEqual([])
  })
})
