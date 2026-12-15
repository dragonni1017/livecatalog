// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { render, unlabeledControls } from './helpers/form-labels-dom'

// The admin "Buy a shipping label" panel (components/admin/ShippingLabelPanel):
// suggested boxes -> Get rates -> pick one -> Buy label, against stubbed routes.

const refresh = vi.fn()
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))

const posted: { url: string; body: Record<string, unknown> }[] = []
beforeEach(() => {
  posted.length = 0
  refresh.mockClear()
  vi.stubGlobal('confirm', vi.fn(() => true))
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status })
    if (!init?.method) {
      return json({
        configured: true,
        testMode: true,
        status: 'converted',
        shipTo: { name: 'Pat', company: 'Pat Co', street1: '9 Test Ave', city: 'Fresno', state: 'CA', zip: '93701', country: 'US' },
        parcels: [{ length: 20, width: 15, height: 12, weight: 30, note: 'F1 case 1 of 1', estimated: false }],
        missing: ['F2'],
      })
    }
    const body = JSON.parse(String(init.body))
    posted.push({ url, body })
    if (url.endsWith('/shipping')) {
      return json({ rates: [
        { id: 'rate_ups', amountCents: 1985, currency: 'USD', carrier: 'ups', provider: 'UPS', service: 'Ground', estimatedDays: 4 },
        { id: 'rate_fedex', amountCents: 2410, currency: 'USD', carrier: 'fedex', provider: 'FedEx', service: 'Ground', estimatedDays: 3 },
      ], messages: [] })
    }
    return json({ ok: true, emailed: true, label: { carrier: 'ups', tracking: '1Z999AA10123456784', labelUrl: 'https://deliver.goshippo.com/l.pdf', trackingUrl: null, test: true } })
  }))
})
afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 10)) })
const click = async (el: Element | null | undefined) => { await act(async () => { (el as HTMLElement).click() }); await settle() }
const button = (c: HTMLElement, text: string) => [...c.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)

describe('ShippingLabelPanel', () => {
  it('suggested boxes -> rates cheapest first -> buy the picked one', async () => {
    const Panel = (await import('../components/admin/ShippingLabelPanel')).default
    const { container } = await render(Panel, { id: 'o1' })
    await settle()
    expect(container.textContent).toContain('Test mode: labels are free and not real')
    expect(container.textContent).toContain('To Pat Co, 9 Test Ave, Fresno, CA 93701')
    expect(container.textContent).toContain('No carton size or case size for F2')
    expect(container.textContent).toContain('F1 case 1 of 1')
    expect(unlabeledControls(container)).toEqual([])

    await click(button(container, 'Get rates'))
    expect(posted[0]).toEqual({ url: '/admin/api/orders/o1/shipping', body: { parcels: [{ length: 20, width: 15, height: 12, weight: 30 }] } })
    const labels = [...container.querySelectorAll('fieldset label')].map((l) => l.textContent)
    expect(labels[0]).toContain('$19.85')
    expect(labels[0]).toContain('UPS Ground')
    expect((button(container, 'Buy label') as HTMLButtonElement).disabled).toBe(true)
    expect(unlabeledControls(container)).toEqual([])

    await click(container.querySelector('input[value="rate_ups"]'))
    await click(button(container, 'Buy label'))
    expect(window.confirm).toHaveBeenCalledWith('Buy the label: UPS Ground for $19.85 (TEST label, not charged)?')
    expect(posted[1]).toEqual({ url: '/admin/api/orders/o1/shipping/label', body: { rateId: 'rate_ups', provider: 'UPS', amountCents: 1985, notify: true } })
    expect(container.textContent).toContain('Label bought: UPS 1Z999AA10123456784. The customer was emailed.')
    expect(container.querySelector('a[href="https://deliver.goshippo.com/l.pdf"]')?.textContent).toContain('Print the label')
    expect(refresh).toHaveBeenCalled()
  })

  it('cancelling the confirm buys nothing', async () => {
    vi.stubGlobal('confirm', vi.fn(() => false))
    const Panel = (await import('../components/admin/ShippingLabelPanel')).default
    const { container } = await render(Panel, { id: 'o1' })
    await settle()
    await click(button(container, 'Get rates'))
    await click(container.querySelector('input[value="rate_ups"]'))
    await click(button(container, 'Buy label'))
    expect(posted.filter((p) => p.url.endsWith('/label'))).toEqual([])
  })
})
