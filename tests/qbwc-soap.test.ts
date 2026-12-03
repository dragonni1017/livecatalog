import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// The Web Connector's SOAP envelope, parsed by fast-xml-parser in
// app/api/qbwc/route.ts. tests/qbxml.test.ts covers the qbXML inside; this
// covers the envelope itself (added when fast-xml-parser went 5.11 -> 5.12 for
// GHSA-474x-hrwr-fgx4 / GHSA-7cfw-w2rf-f3jc: the endpoint is public and parses
// before it checks the Web Connector's password).

vi.mock('../lib/supabase', () => ({ getAdminClient: () => ({}) }))

const { POST } = await import('../app/api/qbwc/route')
const NS = 'http://developer.intuit.com/'
const envelope = (body: string) =>
  `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><soap:Body>${body}</soap:Body></soap:Envelope>`
const call = (xml: string) => POST(new NextRequest('http://x/api/qbwc', { method: 'POST', body: xml, headers: { 'content-type': 'text/xml' } }))

beforeEach(() => {
  process.env.QBWC_USERNAME = 'qbuser'
  process.env.QBWC_PASSWORD = 'qbpass'
})

describe('POST /api/qbwc SOAP envelope', () => {
  it('answers serverVersion and clientVersion', async () => {
    expect(await (await call(envelope(`<serverVersion xmlns="${NS}"/>`))).text()).toContain('<serverVersionResult>1.0</serverVersionResult>')
    expect(await (await call(envelope(`<clientVersion xmlns="${NS}"><strVersion>2.3.0.215</strVersion></clientVersion>`))).text()).toContain('<clientVersionResult></clientVersionResult>')
  })

  it('reads authenticate credentials out of the envelope (wrong password -> nvu, no session)', async () => {
    const res = await call(envelope(`<authenticate xmlns="${NS}"><strUserName>qbuser</strUserName><strPassword>wrong</strPassword></authenticate>`))
    expect(await res.text()).toMatch(/<authenticateResult><string><\/string><string>nvu<\/string><\/authenticateResult>/)
  })

  it('rejects junk and envelopes without an operation', async () => {
    expect((await call('not xml at all <<<')).status).toBe(400)
    expect((await call(envelope(''))).status).toBe(400)
    expect((await call(envelope(`<deleteEverything xmlns="${NS}"/>`))).status).toBe(501)
  })

  it('a long unterminated tag (the advisory pattern) comes back fast', async () => {
    const t = Date.now()
    const res = await call(envelope(`<authenticate xmlns="${NS}"><strUserName>${'<a '.repeat(20000)}`))
    expect(res.status).toBeLessThan(600)
    expect(Date.now() - t).toBeLessThan(2000)
  })
})
