import { describe, expect, it } from 'vitest'
import { AUTO_SKIP_ENABLED, shouldAutoSkip } from '../lib/qb-autoskip'
import { parseItemFullQueryRs } from '../lib/qbxml'

const now = new Date('2026-12-16T12:00:00Z')
const none = new Set<string>()

describe('shouldAutoSkip', () => {
  const old = '2023-05-01T09:00:00-08:00'
  it('old, never sold, on no container, not a product: skipped', () => {
    expect(shouldAutoSkip({ sku: 'T640461', timeCreated: old, hasProduct: false }, none, none, now)).toBe(true)
  })
  it('a NEW product (created in QuickBooks this year) is never skipped, sold or not', () => {
    expect(shouldAutoSkip({ sku: 'F288195', timeCreated: '2026-12-01T10:00:00-08:00', hasProduct: false }, none, none, now)).toBe(false)
  })
  it('no QuickBooks date: never skipped', () => {
    expect(shouldAutoSkip({ sku: 'X1', timeCreated: null, hasProduct: false }, none, none, now)).toBe(false)
    expect(shouldAutoSkip({ sku: 'X1', timeCreated: 'garbage', hasProduct: false }, none, none, now)).toBe(false)
  })
  it('sold in 12 months (any case), on a container list, or already a product: kept', () => {
    expect(shouldAutoSkip({ sku: 'p273799-46cm', timeCreated: old, hasProduct: false }, new Set(['P273799-46CM']), none, now)).toBe(false)
    expect(shouldAutoSkip({ sku: 'T1', timeCreated: old, hasProduct: false }, none, new Set(['T1']), now)).toBe(false)
    expect(shouldAutoSkip({ sku: 'T1', timeCreated: old, hasProduct: true }, none, none, now)).toBe(false)
  })
  it('just under 12 months old: kept', () => {
    expect(shouldAutoSkip({ sku: 'T1', timeCreated: '2026-01-10T00:00:00Z', hasProduct: false }, none, none, now)).toBe(false)
  })
  it('on since the real dates proved it (90/90 junk, 0/104 created products)', () => {
    expect(AUTO_SKIP_ENABLED).toBe(true)
  })
})

describe('parseItemFullQueryRs: TimeCreated', () => {
  const xml = (created: string) => `<?xml version="1.0"?><QBXML><QBXMLMsgsRs><ItemQueryRs requestID="1" statusCode="0" statusSeverity="Info" statusMessage="Status OK">
    <ItemInventoryRet><ListID>80000001-1</ListID><TimeCreated>${created}</TimeCreated><FullName>Toys:T640461</FullName><IsActive>true</IsActive><SalesPrice>0.00</SalesPrice></ItemInventoryRet>
  </ItemQueryRs></QBXMLMsgsRs></QBXML>`
  it('keeps QuickBooks TimeCreated as sent', () => {
    expect(parseItemFullQueryRs(xml('2019-03-04T10:22:11-08:00')).items[0].timeCreated).toBe('2019-03-04T10:22:11-08:00')
  })
  it('drops a value that is not a date', () => {
    expect(parseItemFullQueryRs(xml('not a date')).items[0].timeCreated).toBeUndefined()
  })
})
