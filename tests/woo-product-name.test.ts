import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { decodeWooName, getWooProductBySku, updateWooProductName } from '@/lib/woo'

describe('decodeWooName', () => {
  it('decodes the entities WooCommerce puts in product names', () => {
    expect(decodeWooName('Double Side Pink &amp; Gold Flora Paper')).toBe('Double Side Pink & Gold Flora Paper')
    expect(decodeWooName('Bag 7&quot; &lt;new&gt; &#8211; &#x2013;')).toBe('Bag 7" <new> – –')
  })
  it('decodes &amp; last, so a literal "&amp;lt;" stays "&lt;"', () => {
    expect(decodeWooName('a &amp;lt; b')).toBe('a &lt; b')
  })
  it('leaves plain names alone', () => {
    expect(decodeWooName('Hot Pink Pull-String Bag 7" - 12/pk 20bx/cs cs.240')).toBe('Hot Pink Pull-String Bag 7" - 12/pk 20bx/cs cs.240')
  })
})

describe('Woo product name read/write', () => {
  beforeEach(() => {
    vi.stubEnv('WOO_STORE_URL', 'shop.example.com')
    vi.stubEnv('WOO_CONSUMER_KEY', 'k')
    vi.stubEnv('WOO_CONSUMER_SECRET', 's')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('returns the looked-up name decoded, so it can match the expected name', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify([{ id: 7, name: 'Black &amp; Red' }]))))
    expect(await getWooProductBySku('F1')).toEqual({ ok: true, product: { id: 7, name: 'Black & Red' } })
  })

  it('returns the echoed name decoded, so a rename with "&" verifies', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ id: 7, name: 'Black &amp; Red' }))))
    expect(await updateWooProductName(7, 'Black & Red')).toEqual({ ok: true, name: 'Black & Red' })
  })
})
