import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// The Web Connector's sendRequestXML for a queued order, end to end through
// app/api/qbwc/route.ts against an in-memory stand-in for the DB: the
// SalesOrderAdd it hands QuickBooks. A case-break line (full cases at the
// case price + extras, #443) goes as two lines with an exact total (#446);
// an ordinary line is one line, as before.

type Row = Record<string, unknown>
const st = vi.hoisted(() => ({ tables: {} as Record<string, Row[]> }))

vi.mock('../lib/supabase', () => {
  const from = (table: string) => {
    let rows = [...(st.tables[table] ?? [])]
    const b: Record<string, unknown> = {}
    const chain = ['select', 'order', 'limit', 'gte', 'lt', 'lte', 'gt', 'not', 'neq', 'or', 'range', 'update', 'insert', 'upsert', 'delete']
    for (const m of chain) b[m] = () => b
    b.eq = (k: string, v: unknown) => { rows = rows.filter((r) => r[k] === undefined || r[k] === v); return b }
    b.ilike = (k: string, v: string) => { rows = rows.filter((r) => String(r[k] ?? '').toLowerCase() === v.replace(/\\/g, '').toLowerCase()); return b }
    b.in = (k: string, vals: unknown[]) => { rows = rows.filter((r) => vals.includes(r[k])); return b }
    b.is = (k: string, v: unknown) => { rows = rows.filter((r) => (v === null ? r[k] == null : r[k] === v)); return b }
    b.maybeSingle = async () => ({ data: rows[0] ?? null, error: null })
    b.single = async () => ({ data: rows[0] ?? null, error: rows[0] ? null : { message: 'no rows' } })
    b.then = (res: (v: unknown) => void) => res({ data: rows, error: null, count: rows.length })
    return b
  }
  const rpc = async () => ({ data: null, error: null })
  return { getAdminClient: () => ({ from, rpc }) }
})

const { POST } = await import('../app/api/qbwc/route')
const NS = 'http://developer.intuit.com/'
const sendRequestXML = async () => {
  const xml = `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><sendRequestXML xmlns="${NS}"><ticket>T1</ticket><strHCPResponse></strHCPResponse><strCompanyFileName></strCompanyFileName><qbXMLCountry>US</qbXMLCountry><qbXMLMajorVers>13</qbXMLMajorVers><qbXMLMinorVers>0</qbXMLMinorVers></sendRequestXML></soap:Body></soap:Envelope>`
  const res = await POST(new NextRequest('http://x/api/qbwc', { method: 'POST', body: xml, headers: { 'content-type': 'text/xml' } }))
  const text = await res.text()
  const inner = text.match(/<sendRequestXMLResult>([\s\S]*)<\/sendRequestXMLResult>/)?.[1] ?? ''
  return inner.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
}
const lineAdds = (qbxml: string) =>
  [...qbxml.matchAll(/<SalesOrderLineAdd>[\s\S]*?<ListID>(.*?)<\/ListID>[\s\S]*?<Desc>(.*?)<\/Desc>[\s\S]*?<Quantity>(.*?)<\/Quantity>[\s\S]*?<Rate>(.*?)<\/Rate>[\s\S]*?<\/SalesOrderLineAdd>/g)]
    .map((m) => ({ item: m[1], desc: m[2], qty: Number(m[3]), rate: Number(m[4]) }))

beforeEach(() => {
  st.tables = {
    qb_sessions: [{ ticket: 'T1', opened_at: new Date().toISOString(), closed_at: null, pending_request_kind: null, pending_order_id: null, pending_ref: null }],
    qb_sync_queue: [{ id: 'q1', order_id: 'o1', skip_fuzzy_match: false, status: 'pending' }],
    order_requests: [{ id: 'o1', reference_code: 'ORD-2026-EXC-0053', customer_name: 'Test', customer_company: 'Test Co', customer_email: 'buyer@example.com', po_number: null, notes: null, promo_code: null, ship_address1: null }],
    order_items: [
      // 3 cases of 12 at $6.00 + 11 at $7.20 = $295.20
      { order_id: 'o1', sku: 'F287853', name: 'Bow - 1/pk 12bx/cs', qty: 47, line_total_cents: 29520 },
      // An ordinary line: 3 at $2.50
      { order_id: 'o1', sku: 'B2', name: 'Box', qty: 3, line_total_cents: 750 },
    ],
    qb_customer_links: [{ email: 'buyer@example.com', qb_customer_list_id: 'C-1' }],
    qb_item_links: [{ sku: 'F287853', qb_item_list_id: 'I-BOW' }, { sku: 'B2', qb_item_list_id: 'I-BOX' }],
    products: [{ sku: 'F287853', case_price_cents: 600 }, { sku: 'B2', case_price_cents: null }],
  }
  process.env.QBWC_USERNAME = 'qbuser'
  process.env.QBWC_PASSWORD = 'qbpass'
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('sendRequestXML: the SalesOrderAdd for a queued order', () => {
  it('a case-break line goes as cases + extras, exact total; an ordinary line is one line', async () => {
    const qbxml = await sendRequestXML()
    expect(qbxml).toContain('<SalesOrderAddRq')
    expect(qbxml).toContain('<ListID>C-1</ListID>')
    const lines = lineAdds(qbxml)
    expect(lines).toEqual([
      { item: 'I-BOW', desc: 'Bow - 1/pk 12bx/cs (3 cases of 12 @ $6.00/ea, case price)', qty: 36, rate: 6 },
      { item: 'I-BOW', desc: 'Bow - 1/pk 12bx/cs (11 extra @ $7.20/ea)', qty: 11, rate: 7.2 },
      { item: 'I-BOX', desc: 'Box (ordered @ $2.50/ea)', qty: 3, rate: 2.5 },
    ])
    const bowTotal = Math.round(lines.filter((l) => l.item === 'I-BOW').reduce((n, l) => n + l.qty * l.rate * 100, 0))
    expect(bowTotal).toBe(29520) // was 47 x $6.28 = $295.16
  })

  it("the case price changed since the order: one line at the rounded rate, as before", async () => {
    st.tables.products[0].case_price_cents = 550
    const lines = lineAdds(await sendRequestXML())
    expect(lines[0]).toEqual({ item: 'I-BOW', desc: 'Bow - 1/pk 12bx/cs (ordered @ $6.28/ea)', qty: 47, rate: 6.28 })
    expect(lines).toHaveLength(2)
  })
})
