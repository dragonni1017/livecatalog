import { describe, expect, it } from 'vitest'
import { summarizeFunnel, type FunnelEvent } from '../lib/funnel'

const e = (visitor_id: string, type: string, source: string | null = null): FunnelEvent => ({ visitor_id, type, source })

describe('summarizeFunnel', () => {
  const rows = [
    e('a', 'view', 'qr'), // a scanned, added, opened, submitted
    e('a', 'add_to_cart'),
    e('a', 'cart_view'),
    e('a', 'quote_submitted'),
    e('b', 'view', 'qr'), // b scanned twice, added only
    e('b', 'view', 'qr'),
    e('b', 'add_to_cart'),
    e('c', 'view'), // c browsed normally and submitted
    e('c', 'add_to_cart'),
    e('c', 'cart_view'),
    e('c', 'quote_submitted'),
    e('d', 'search'),
    e('e', 'add_to_cart', 'qr'), // a source on a non-view event isn't a scan
  ]
  const { steps, qr } = summarizeFunnel(rows)

  it('counts distinct visitors per step', () => {
    expect(steps.map((s) => s.visitors)).toEqual([5, 4, 2, 2])
  })
  it('QR: scans are tagged views; visitors are distinct', () => {
    expect(qr.scans).toBe(3)
    expect(qr.visitors).toBe(2)
  })
  it('QR: only scanners count toward the QR follow-through', () => {
    expect(qr).toMatchObject({ addedToCart: 2, openedCart: 1, submittedQuote: 1 })
  })
  it('leaves out the form step and reasons before any are tracked', () => {
    expect(steps.map((s) => s.label)).not.toContain('Started the quote form')
    expect(summarizeFunnel(rows).blocked).toEqual([])
  })
  it('form step and why Submit was refused, by distinct visitor', () => {
    const r = summarizeFunnel([
      ...rows,
      e('a', 'quote_form_started'),
      e('c', 'quote_form_started'),
      e('f', 'quote_form_started'),
      e('f', 'quote_submit_blocked', 'missing_zip'),
      e('f', 'quote_submit_blocked', 'missing_zip'),
      e('g', 'quote_submit_blocked', 'missing_zip'),
      e('g', 'quote_submit_blocked', 'invalid_email'),
      e('h', 'quote_submit_blocked'),
    ])
    expect(r.steps.map((s) => [s.label, s.visitors])).toEqual([
      ['Visited (viewed, searched or used the cart)', 8],
      ['Added to cart', 4],
      ['Opened cart', 2],
      ['Started the quote form', 3],
      ['Submitted a quote', 2],
    ])
    expect(r.blocked).toEqual([
      { reason: 'missing_zip', visitors: 2 },
      { reason: 'invalid_email', visitors: 1 },
      { reason: 'missing_other', visitors: 1 },
    ])
  })
  it('empty input', () => {
    expect(summarizeFunnel([])).toEqual({
      byAudience: [],
      steps: [
        { label: 'Visited (viewed, searched or used the cart)', visitors: 0 },
        { label: 'Added to cart', visitors: 0 },
        { label: 'Opened cart', visitors: 0 },
        { label: 'Submitted a quote', visitors: 0 },
      ],
      qr: { scans: 0, visitors: 0, addedToCart: 0, openedCart: 0, submittedQuote: 0 },
      blocked: [],
    })
  })
})

describe('summarizeFunnel: test visitors and who opened the cart (2026-12-29)', () => {
  it('never counts e2etest- visitors', () => {
    const { steps } = summarizeFunnel([e('a', 'add_to_cart'), e('e2etest-b-1', 'add_to_cart'), e('e2etest-b-1', 'cart_view')])
    expect(steps.map((s) => s.visitors)).toEqual([1, 1, 0, 0])
  })
  it('cart openers by audience, and how far each got', () => {
    const { byAudience } = summarizeFunnel([
      e('p1', 'cart_view', 'priced'), e('p1', 'quote_form_started'), e('p1', 'quote_submitted'),
      e('p2', 'cart_view', 'priced'),
      e('g1', 'cart_view', 'guest'), e('g2', 'cart_view', 'guest'), e('g3', 'cart_view', 'guest'), e('g3', 'quote_form_started'),
      e('old', 'cart_view'), // before the audience was recorded: left out
    ])
    expect(byAudience).toEqual([
      { audience: 'priced', openedCart: 2, startedForm: 1, submitted: 1 },
      { audience: 'guest', openedCart: 3, startedForm: 1, submitted: 0 },
    ])
  })
})
