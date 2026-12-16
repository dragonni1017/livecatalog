import { describe, it, expect } from 'vitest'
import {
  buildCustomerAddRq,
  buildCustomerFullQueryRq,
  buildCustomerQueryRq,
  buildItemAddRq,
  buildItemFullQueryRq,
  buildItemQueryRq,
  parseItemFullQueryRs,
  skuFromItemFullName,
  buildSalesOrderAddRq,
  compactRefNumber,
  fallbackPoNumber,
  isNotFoundStatus,
  parseCustomerAddRs,
  parseCustomerFullQueryRs,
  parseCustomerQueryRs,
  parseItemAddRs,
  parseItemQueryRs,
  parseSalesOrderAddRs,
  xmlEscape,
} from '@/lib/qbxml'

describe('xmlEscape', () => {
  it('escapes the five XML-significant characters', () => {
    expect(xmlEscape(`<a> & "b" 'c'`)).toBe('&lt;a&gt; &amp; &quot;b&quot; \'c\'')
  })
})

describe('buildCustomerQueryRq', () => {
  it('wraps the name in a qbXML CustomerQueryRq filtered by FullName', () => {
    const xml = buildCustomerQueryRq('Acme Wholesale')
    expect(xml).toContain('<?qbxml version="13.0"?>')
    expect(xml).toContain('<CustomerQueryRq requestID="1"><FullName>Acme Wholesale</FullName></CustomerQueryRq>')
  })

  it('escapes special characters in the name (apostrophes are left as-is — safe in element text)', () => {
    const xml = buildCustomerQueryRq(`Bob's "Toys" & Co`)
    expect(xml).toContain(`Bob's &quot;Toys&quot; &amp; Co`)
  })
})

describe('buildItemQueryRq', () => {
  it('wraps the SKU in a qbXML ItemQueryRq filtered by FullName', () => {
    const xml = buildItemQueryRq('ABC-123')
    expect(xml).toContain('<ItemQueryRq requestID="1"><FullName>ABC-123</FullName></ItemQueryRq>')
  })
})

describe('buildSalesOrderAddRq', () => {
  it('builds a SalesOrderAdd with customer ref, memo, PO number, and one line per item', () => {
    const xml = buildSalesOrderAddRq({
      qbCustomerListId: '80000073-1234567890',
      memo: 'ORD-2026-0011',
      poNumber: 'PO-999',
      lines: [
        { qbItemListId: '50000001-1111111111', desc: '3D Printed Snakes', qty: 4, rateCents: 125 },
        { qbItemListId: '50000002-2222222222', desc: '3D Printed Snake Eggs', qty: 2, rateCents: 250 },
      ],
    })
    expect(xml).toContain('<SalesOrderAddRq requestID="1">')
    expect(xml).toContain('<CustomerRef><ListID>80000073-1234567890</ListID></CustomerRef>')
    expect(xml).toContain('<Memo>ORD-2026-0011</Memo>')
    expect(xml).toContain('<PONumber>PO-999</PONumber>')
    expect(xml).toContain('<ItemRef><ListID>50000001-1111111111</ListID></ItemRef>')
    expect(xml).toContain('<Quantity>4</Quantity>')
    expect(xml).toContain('<Rate>1.25</Rate>')
    expect(xml).toContain('<ItemRef><ListID>50000002-2222222222</ListID></ItemRef>')
    expect(xml).toContain('<Rate>2.50</Rate>')
  })

  it('never sends RefNumber -- QuickBooks must assign its own auto Sales Order number', () => {
    const xml = buildSalesOrderAddRq({
      qbCustomerListId: 'X',
      memo: 'ORD-2026-0011',
      poNumber: 'PO-999',
      lines: [{ qbItemListId: 'Y', desc: 'Item', qty: 1, rateCents: 100 }],
    })
    expect(xml).not.toContain('RefNumber')
  })

  it('omits PONumber entirely when none is given', () => {
    const xml = buildSalesOrderAddRq({
      qbCustomerListId: 'X',
      memo: 'ORD-2026-0012',
      poNumber: null,
      lines: [{ qbItemListId: 'Y', desc: 'Item', qty: 1, rateCents: 100 }],
    })
    expect(xml).not.toContain('PONumber')
  })

  it('includes ShipAddress with Addr2/Country omitted when not given', () => {
    const xml = buildSalesOrderAddRq({
      qbCustomerListId: 'X',
      memo: 'ORD-2026-0013',
      shipAddress: { addr1: '123 Main St', city: 'Vernon', state: 'CA', zip: '90058' },
      lines: [{ qbItemListId: 'Y', desc: 'Item', qty: 1, rateCents: 100 }],
    })
    expect(xml).toContain('<ShipAddress>')
    expect(xml).toContain('<Addr1>123 Main St</Addr1>')
    expect(xml).toContain('<City>Vernon</City>')
    expect(xml).toContain('<State>CA</State>')
    expect(xml).toContain('<PostalCode>90058</PostalCode>')
    expect(xml).not.toContain('<Addr2>')
    expect(xml).not.toContain('<Country>')
  })

  it('includes Addr2 and Country when given', () => {
    const xml = buildSalesOrderAddRq({
      qbCustomerListId: 'X',
      memo: 'ORD-2026-0013',
      shipAddress: { addr1: '123 Main St', addr2: 'Suite 4', city: 'Vernon', state: 'CA', zip: '90058', country: 'US' },
      lines: [{ qbItemListId: 'Y', desc: 'Item', qty: 1, rateCents: 100 }],
    })
    expect(xml).toContain('<Addr2>Suite 4</Addr2>')
    expect(xml).toContain('<Country>US</Country>')
  })

  it('omits ShipAddress entirely when none is given', () => {
    const xml = buildSalesOrderAddRq({
      qbCustomerListId: 'X',
      memo: 'ORD-2026-0013',
      lines: [{ qbItemListId: 'Y', desc: 'Item', qty: 1, rateCents: 100 }],
    })
    expect(xml).not.toContain('ShipAddress')
  })

  it('orders elements per the qbXML SalesOrderAdd OSR schema: CustomerRef, ShipAddress, PONumber, Memo, line items', () => {
    const xml = buildSalesOrderAddRq({
      qbCustomerListId: 'X',
      memo: 'ORD-2026-0014',
      poNumber: 'PO-1',
      shipAddress: { addr1: '123 Main St', city: 'Vernon', state: 'CA', zip: '90058' },
      lines: [{ qbItemListId: 'Y', desc: 'Item', qty: 1, rateCents: 100 }],
    })
    const customerIdx = xml.indexOf('<CustomerRef>')
    const shipIdx = xml.indexOf('<ShipAddress>')
    const poIdx = xml.indexOf('<PONumber>')
    const memoIdx = xml.indexOf('<Memo>')
    const lineIdx = xml.indexOf('<SalesOrderLineAdd>')
    expect(customerIdx).toBeLessThan(shipIdx)
    expect(shipIdx).toBeLessThan(poIdx)
    expect(poIdx).toBeLessThan(memoIdx)
    expect(memoIdx).toBeLessThan(lineIdx)
  })
})

describe('compactRefNumber', () => {
  it('keeps just the sequence number for a non-tier reference code', () => {
    expect(compactRefNumber('ORD-2026-0012')).toBe('0012')
  })

  it('keeps tier + sequence for a rep-order reference code', () => {
    expect(compactRefNumber('ORD-2026-WHO-0011')).toBe('WHO-0011')
    expect(compactRefNumber('ORD-2026-DIS-0003')).toBe('DIS-0003')
  })

  it('never exceeds 11 characters (QuickBooks RefNumber cap)', () => {
    expect(compactRefNumber('ORD-2026-WHO-0011').length).toBeLessThanOrEqual(11)
    expect(compactRefNumber('ORD-2026-0012').length).toBeLessThanOrEqual(11)
  })
})

describe('fallbackPoNumber', () => {
  it('uses the full reference code when it fits within 25 characters', () => {
    expect(fallbackPoNumber('ORD-2026-0012')).toBe('ORD-2026-0012')
    expect(fallbackPoNumber('ORD-2026-WHO-0011')).toBe('ORD-2026-WHO-0011')
  })

  it('falls back to the compact tier-seq form when the reference code exceeds 25 characters', () => {
    const longCode = 'ORD-2026-DISTRIBUTION-CHAIN-0011' // 32 chars
    expect(fallbackPoNumber(longCode)).toBe(compactRefNumber(longCode))
    expect(fallbackPoNumber(longCode).length).toBeLessThanOrEqual(25)
  })
})

describe('parseCustomerQueryRs', () => {
  it('extracts ListID and FullName on a successful single-match response', () => {
    const xml = `<?xml version="1.0"?><QBXML><QBXMLMsgsRs>
      <CustomerQueryRs requestID="1" statusCode="0" statusSeverity="Info" statusMessage="Status OK">
        <CustomerRet><ListID>80000073-1234567890</ListID><FullName>Acme Wholesale</FullName></CustomerRet>
      </CustomerQueryRs>
    </QBXMLMsgsRs></QBXML>`
    const result = parseCustomerQueryRs(xml)
    expect(result.status.ok).toBe(true)
    expect(result.status.code).toBe(0)
    expect(result.listId).toBe('80000073-1234567890')
    expect(result.fullName).toBe('Acme Wholesale')
  })

  it('takes the first match when QuickBooks returns multiple customers', () => {
    const xml = `<?xml version="1.0"?><QBXML><QBXMLMsgsRs>
      <CustomerQueryRs requestID="1" statusCode="0" statusSeverity="Info" statusMessage="Status OK">
        <CustomerRet><ListID>FIRST</ListID><FullName>Acme A</FullName></CustomerRet>
        <CustomerRet><ListID>SECOND</ListID><FullName>Acme B</FullName></CustomerRet>
      </CustomerQueryRs>
    </QBXMLMsgsRs></QBXML>`
    const result = parseCustomerQueryRs(xml)
    expect(result.listId).toBe('FIRST')
  })

  it('reports a non-ok status with no listId on a QuickBooks error (e.g. no match)', () => {
    const xml = `<?xml version="1.0"?><QBXML><QBXMLMsgsRs>
      <CustomerQueryRs requestID="1" statusCode="500" statusSeverity="Warn" statusMessage="Nothing was returned">
      </CustomerQueryRs>
    </QBXMLMsgsRs></QBXML>`
    const result = parseCustomerQueryRs(xml)
    expect(result.status.ok).toBe(false)
    expect(result.status.code).toBe(500)
    expect(result.status.message).toBe('Nothing was returned')
    expect(result.listId).toBeUndefined()
  })
})

describe('buildCustomerFullQueryRq', () => {
  it('builds an unfiltered CustomerQueryRq with iterator="Start" and MaxReturned', () => {
    const xml = buildCustomerFullQueryRq({ iterator: 'Start', maxReturned: 100 })
    expect(xml).toContain('<CustomerQueryRq requestID="1" iterator="Start"><MaxReturned>100</MaxReturned><IncludeRetElement>')
    expect(xml).not.toContain('<FullName>')
  })

  it('asks only for the fields the parser reads, after MaxReturned (qbXML element order)', () => {
    const xml = buildCustomerFullQueryRq({ iterator: 'Start', maxReturned: 100 })
    const asked = [...xml.matchAll(/<IncludeRetElement>(\w+)<\/IncludeRetElement>/g)].map((m) => m[1])
    expect(asked).toEqual(['ListID', 'FullName', 'CompanyName', 'Email', 'Phone', 'SalesRepRef'])
    expect(xml.indexOf('</MaxReturned>')).toBeLessThan(xml.indexOf('<IncludeRetElement>'))
  })

  it('builds a CustomerQueryRq with iterator="Continue" and iteratorID when resuming', () => {
    const xml = buildCustomerFullQueryRq({ iterator: 'Continue', iteratorID: '{abc-123}', maxReturned: 100 })
    expect(xml).toContain('<CustomerQueryRq requestID="1" iterator="Continue" iteratorID="{abc-123}">')
  })

  it('falls back to iterator="Start" if Continue is requested without an iteratorID', () => {
    const xml = buildCustomerFullQueryRq({ iterator: 'Continue' })
    expect(xml).toContain('iterator="Start"')
    expect(xml).not.toContain('iterator="Continue"')
  })
})

describe('parseCustomerFullQueryRs', () => {
  it('extracts every CustomerRet, not just the first', () => {
    const xml = `<?xml version="1.0"?><QBXML><QBXMLMsgsRs>
      <CustomerQueryRs requestID="1" statusCode="0" statusSeverity="Info" statusMessage="Status OK">
        <CustomerRet><ListID>ID-1</ListID><FullName>Acme A</FullName><CompanyName>Acme Co</CompanyName><Email>a@acme.com</Email></CustomerRet>
        <CustomerRet><ListID>ID-2</ListID><FullName>Acme B</FullName></CustomerRet>
      </CustomerQueryRs>
    </QBXMLMsgsRs></QBXML>`
    const result = parseCustomerFullQueryRs(xml)
    expect(result.status.ok).toBe(true)
    expect(result.customers).toHaveLength(2)
    expect(result.customers[0]).toEqual({ listId: 'ID-1', fullName: 'Acme A', companyName: 'Acme Co', email: 'a@acme.com', phone: undefined })
    expect(result.customers[1]).toEqual({ listId: 'ID-2', fullName: 'Acme B', companyName: undefined, email: undefined, phone: undefined })
  })

  it('reads iteratorID and iteratorRemainingCount off CustomerQueryRs when more pages remain', () => {
    const xml = `<?xml version="1.0"?><QBXML><QBXMLMsgsRs>
      <CustomerQueryRs requestID="1" statusCode="0" statusSeverity="Info" statusMessage="Status OK" iteratorID="{iter-1}" iteratorRemainingCount="42">
        <CustomerRet><ListID>ID-1</ListID><FullName>Acme A</FullName></CustomerRet>
      </CustomerQueryRs>
    </QBXMLMsgsRs></QBXML>`
    const result = parseCustomerFullQueryRs(xml)
    expect(result.iteratorId).toBe('{iter-1}')
    expect(result.remainingCount).toBe(42)
  })

  it('handles a single CustomerRet (not wrapped in an array)', () => {
    const xml = `<?xml version="1.0"?><QBXML><QBXMLMsgsRs>
      <CustomerQueryRs requestID="1" statusCode="0" statusSeverity="Info" statusMessage="Status OK" iteratorRemainingCount="0">
        <CustomerRet><ListID>ID-1</ListID><FullName>Acme A</FullName></CustomerRet>
      </CustomerQueryRs>
    </QBXMLMsgsRs></QBXML>`
    const result = parseCustomerFullQueryRs(xml)
    expect(result.customers).toHaveLength(1)
    expect(result.remainingCount).toBe(0)
  })

  it('returns an empty customer list and no crash on a non-ok status', () => {
    const xml = `<?xml version="1.0"?><QBXML><QBXMLMsgsRs>
      <CustomerQueryRs requestID="1" statusCode="3000" statusSeverity="Error" statusMessage="Bad request">
      </CustomerQueryRs>
    </QBXMLMsgsRs></QBXML>`
    const result = parseCustomerFullQueryRs(xml)
    expect(result.status.ok).toBe(false)
    expect(result.customers).toEqual([])
  })
})

describe('parseItemQueryRs', () => {
  it('finds the *Ret element regardless of QuickBooks item type', () => {
    const xml = `<?xml version="1.0"?><QBXML><QBXMLMsgsRs>
      <ItemQueryRs requestID="1" statusCode="0" statusSeverity="Info" statusMessage="Status OK">
        <ItemNonInventoryRet><ListID>50000001-1111111111</ListID><FullName>ABC-123</FullName></ItemNonInventoryRet>
      </ItemQueryRs>
    </QBXMLMsgsRs></QBXML>`
    const result = parseItemQueryRs(xml)
    expect(result.status.ok).toBe(true)
    expect(result.listId).toBe('50000001-1111111111')
    expect(result.fullName).toBe('ABC-123')
  })
})

describe('isNotFoundStatus', () => {
  it('is true only for statusCode 500 (qbXML "no match" on a name-filtered query)', () => {
    expect(isNotFoundStatus({ code: 500, severity: 'Warn', message: '', ok: false })).toBe(true)
    expect(isNotFoundStatus({ code: 0, severity: 'Info', message: '', ok: true })).toBe(false)
    expect(isNotFoundStatus({ code: 3140, severity: 'Error', message: '', ok: false })).toBe(false)
  })
})

describe('buildCustomerAddRq', () => {
  it('wraps just the name in a qbXML CustomerAddRq when no phone/email given', () => {
    const xml = buildCustomerAddRq('QBWC Test 1')
    expect(xml).toContain('<CustomerAddRq requestID="1"><CustomerAdd><Name>QBWC Test 1</Name></CustomerAdd></CustomerAddRq>')
  })

  it('includes Phone and Email, in that order, when given', () => {
    const xml = buildCustomerAddRq('QBWC Test 1', '555-1234', 'test@example.com')
    expect(xml).toContain('<Name>QBWC Test 1</Name><Phone>555-1234</Phone><Email>test@example.com</Email>')
  })

  it('omits Phone/Email individually when null', () => {
    expect(buildCustomerAddRq('X', null, 'e@x.com')).not.toContain('<Phone>')
    expect(buildCustomerAddRq('X', '555-0000', null)).not.toContain('<Email>')
  })
})

describe('buildItemAddRq', () => {
  it('builds an ItemNonInventoryAddRq with the given SKU as Name and a sale-only (SalesOrPurchase) account ref', () => {
    const xml = buildItemAddRq('3D801155', 'Revenue')
    expect(xml).toContain('<ItemNonInventoryAddRq requestID="1">')
    expect(xml).toContain('<Name>3D801155</Name>')
    expect(xml).toContain('<SalesOrPurchase>')
    expect(xml).toContain('<AccountRef><FullName>Revenue</FullName></AccountRef>')
    expect(xml).not.toContain('SalesAndPurchase')
  })
})

describe('parseCustomerAddRs', () => {
  it('extracts ListID and FullName on success', () => {
    const xml = `<?xml version="1.0"?><QBXML><QBXMLMsgsRs>
      <CustomerAddRs requestID="1" statusCode="0" statusSeverity="Info" statusMessage="Status OK">
        <CustomerRet><ListID>80000099-1111111111</ListID><FullName>QBWC Test 1</FullName></CustomerRet>
      </CustomerAddRs>
    </QBXMLMsgsRs></QBXML>`
    const result = parseCustomerAddRs(xml)
    expect(result.status.ok).toBe(true)
    expect(result.listId).toBe('80000099-1111111111')
    expect(result.fullName).toBe('QBWC Test 1')
  })
})

describe('parseItemAddRs', () => {
  it('extracts ListID and FullName on success', () => {
    const xml = `<?xml version="1.0"?><QBXML><QBXMLMsgsRs>
      <ItemNonInventoryAddRs requestID="1" statusCode="0" statusSeverity="Info" statusMessage="Status OK">
        <ItemNonInventoryRet><ListID>50000099-2222222222</ListID><FullName>3D801155</FullName></ItemNonInventoryRet>
      </ItemNonInventoryAddRs>
    </QBXMLMsgsRs></QBXML>`
    const result = parseItemAddRs(xml)
    expect(result.status.ok).toBe(true)
    expect(result.listId).toBe('50000099-2222222222')
    expect(result.fullName).toBe('3D801155')
  })

  it('reports failure when the account reference is invalid', () => {
    const xml = `<?xml version="1.0"?><QBXML><QBXMLMsgsRs>
      <ItemNonInventoryAddRs requestID="1" statusCode="3210" statusSeverity="Error" statusMessage="Invalid account">
      </ItemNonInventoryAddRs>
    </QBXMLMsgsRs></QBXML>`
    const result = parseItemAddRs(xml)
    expect(result.status.ok).toBe(false)
    expect(result.listId).toBeUndefined()
  })
})

describe('parseSalesOrderAddRs', () => {
  it('extracts the TxnID on success', () => {
    const xml = `<?xml version="1.0"?><QBXML><QBXMLMsgsRs>
      <SalesOrderAddRs requestID="1" statusCode="0" statusSeverity="Info" statusMessage="Status OK">
        <SalesOrderRet><TxnID>ABC-TXN-1</TxnID><RefNumber>ORD-2026-0011</RefNumber></SalesOrderRet>
      </SalesOrderAddRs>
    </QBXMLMsgsRs></QBXML>`
    const result = parseSalesOrderAddRs(xml)
    expect(result.status.ok).toBe(true)
    expect(result.txnId).toBe('ABC-TXN-1')
  })

  it('reports failure with no txnId when QuickBooks rejects the request', () => {
    const xml = `<?xml version="1.0"?><QBXML><QBXMLMsgsRs>
      <SalesOrderAddRs requestID="1" statusCode="3140" statusSeverity="Error" statusMessage="Invalid reference to ListID">
      </SalesOrderAddRs>
    </QBXMLMsgsRs></QBXML>`
    const result = parseSalesOrderAddRs(xml)
    expect(result.status.ok).toBe(false)
    expect(result.status.code).toBe(3140)
    expect(result.txnId).toBeUndefined()
  })
})

describe('buildItemFullQueryRq', () => {
  it('starts an unfiltered, paged query that includes inactive items', () => {
    const xml = buildItemFullQueryRq({ iterator: 'Start', maxReturned: 100 })
    expect(xml).toContain('<ItemQueryRq requestID="1" iterator="Start">')
    expect(xml).toContain('<MaxReturned>100</MaxReturned>')
    // A discontinued item is exactly the one you want to recognise rather
    // than silently re-create, so the default ActiveOnly is overridden.
    expect(xml).toContain('<ActiveStatus>All</ActiveStatus>')
    expect(xml).not.toContain('<FullName>')
  })

  it('resumes with the iteratorID QuickBooks handed back', () => {
    const xml = buildItemFullQueryRq({ iterator: 'Continue', iteratorID: '{iter-9}', maxReturned: 100 })
    expect(xml).toContain('iterator="Continue"')
    expect(xml).toContain('iteratorID="{iter-9}"')
  })

  it('falls back to Start when asked to continue with no iteratorID', () => {
    // Resuming without one would be rejected by QuickBooks; starting over is
    // the recoverable behaviour.
    expect(buildItemFullQueryRq({ iterator: 'Continue', iteratorID: null })).toContain('iterator="Start"')
  })
})

describe('skuFromItemFullName', () => {
  // QuickBooks sub-items carry their parent in FullName. A QBD Item List
  // export needed 813 of these stripped before it matched the catalog.
  it('strips a parent-item prefix', () => {
    expect(skuFromItemFullName('Backpack:F286716')).toBe('F286716')
  })

  it('leaves a plain SKU alone and keeps hyphenated variants intact', () => {
    expect(skuFromItemFullName('F286716')).toBe('F286716')
    expect(skuFromItemFullName('Plush:P273814-60cm')).toBe('P273814-60cm')
  })
})

describe('parseItemFullQueryRs', () => {
  it('collects every item type, not just one Ret element', () => {
    // An unfiltered item query returns a different element per item type.
    // Assuming one would silently drop most of the list.
    const xml = `<?xml version="1.0"?><QBXML><QBXMLMsgsRs>
      <ItemQueryRs requestID="1" statusCode="0" statusSeverity="Info" statusMessage="Status OK" iteratorRemainingCount="0">
        <ItemInventoryRet><ListID>80000001-1</ListID><FullName>F287759</FullName><SalesDesc>White Heart Triple Set Fuzzy-24pcs/cs</SalesDesc><SalesPrice>12.50</SalesPrice><IsActive>true</IsActive></ItemInventoryRet>
        <ItemNonInventoryRet><ListID>80000002-2</ListID><FullName>Backpack:F286716</FullName><SalesOrPurchase><Desc>Kids Backpack</Desc><Price>7.25</Price></SalesOrPurchase></ItemNonInventoryRet>
        <ItemServiceRet><ListID>80000003-3</ListID><FullName>Freight</FullName><SalesOrPurchase><Desc>Freight charge</Desc></SalesOrPurchase></ItemServiceRet>
      </ItemQueryRs></QBXMLMsgsRs></QBXML>`
    const r = parseItemFullQueryRs(xml)

    expect(r.status.ok).toBe(true)
    expect(r.items).toHaveLength(3)
    expect(r.items.map((i) => i.itemType).sort()).toEqual(['Inventory', 'NonInventory', 'Service'])
  })

  it('normalises the description whether it is SalesDesc or nested under SalesOrPurchase', () => {
    const xml = `<?xml version="1.0"?><QBXML><QBXMLMsgsRs>
      <ItemQueryRs requestID="1" statusCode="0" statusSeverity="Info" statusMessage="Status OK">
        <ItemInventoryRet><ListID>1</ListID><FullName>A</FullName><SalesDesc>inventory desc</SalesDesc><SalesPrice>3</SalesPrice></ItemInventoryRet>
        <ItemNonInventoryRet><ListID>2</ListID><FullName>B</FullName><SalesOrPurchase><Desc>non-inventory desc</Desc><Price>4.5</Price></SalesOrPurchase></ItemNonInventoryRet>
      </ItemQueryRs></QBXMLMsgsRs></QBXML>`
    const r = parseItemFullQueryRs(xml)

    expect(r.items.find((i) => i.fullName === 'A')).toMatchObject({ salesDesc: 'inventory desc', salesPrice: 3 })
    expect(r.items.find((i) => i.fullName === 'B')).toMatchObject({ salesDesc: 'non-inventory desc', salesPrice: 4.5 })
  })

  it('keeps the QuickBooks barcode as typed, leading zero and all (direct or in a BarCode aggregate)', () => {
    const xml = `<?xml version="1.0"?><QBXML><QBXMLMsgsRs>
      <ItemQueryRs requestID="1" statusCode="0" statusSeverity="Info" statusMessage="Status OK">
        <ItemInventoryRet><ListID>1</ListID><FullName>F1</FullName><SalesPrice>12.50</SalesPrice><BarCodeValue>012345678905</BarCodeValue></ItemInventoryRet>
        <ItemInventoryRet><ListID>2</ListID><FullName>F2</FullName><BarCode><BarCodeValue>737879106860</BarCodeValue></BarCode></ItemInventoryRet>
        <ItemInventoryRet><ListID>3</ListID><FullName>F3</FullName><SalesDesc>00123</SalesDesc></ItemInventoryRet>
      </ItemQueryRs></QBXMLMsgsRs></QBXML>`
    const r = parseItemFullQueryRs(xml)
    expect(r.items.map((i) => i.barcode)).toEqual(['012345678905', '737879106860', undefined])
    // Numbers still come out as numbers where the pull converts them; text stays text.
    expect(r.items[0].salesPrice).toBe(12.5)
    expect(r.items[2].salesDesc).toBe('00123')
  })

  it('derives sku from a parent-prefixed FullName while keeping the original', () => {
    const xml = `<?xml version="1.0"?><QBXML><QBXMLMsgsRs>
      <ItemQueryRs requestID="1" statusCode="0" statusSeverity="Info" statusMessage="Status OK">
        <ItemInventoryRet><ListID>1</ListID><FullName>Backpack:F286716</FullName></ItemInventoryRet>
      </ItemQueryRs></QBXMLMsgsRs></QBXML>`
    expect(parseItemFullQueryRs(xml).items[0]).toMatchObject({ fullName: 'Backpack:F286716', sku: 'F286716' })
  })

  it('reads the iterator so a multi-page pull can resume', () => {
    const xml = `<?xml version="1.0"?><QBXML><QBXMLMsgsRs>
      <ItemQueryRs requestID="1" statusCode="0" statusSeverity="Info" statusMessage="Status OK" iteratorID="{iter-7}" iteratorRemainingCount="5517">
        <ItemInventoryRet><ListID>1</ListID><FullName>A</FullName></ItemInventoryRet>
      </ItemQueryRs></QBXMLMsgsRs></QBXML>`
    const r = parseItemFullQueryRs(xml)
    expect(r.iteratorId).toBe('{iter-7}')
    expect(r.remainingCount).toBe(5517)
  })

  it('returns no items on an error status rather than a partial page', () => {
    const xml = `<?xml version="1.0"?><QBXML><QBXMLMsgsRs>
      <ItemQueryRs requestID="1" statusCode="3100" statusSeverity="Error" statusMessage="Something failed" />
      </QBXMLMsgsRs></QBXML>`
    const r = parseItemFullQueryRs(xml)
    expect(r.status.ok).toBe(false)
    expect(r.items).toEqual([])
  })

  it('skips a Ret with no ListID or FullName instead of writing a junk row', () => {
    const xml = `<?xml version="1.0"?><QBXML><QBXMLMsgsRs>
      <ItemQueryRs requestID="1" statusCode="0" statusSeverity="Info" statusMessage="Status OK">
        <ItemInventoryRet><ListID>1</ListID></ItemInventoryRet>
        <ItemInventoryRet><ListID>2</ListID><FullName>Good</FullName></ItemInventoryRet>
      </ItemQueryRs></QBXMLMsgsRs></QBXML>`
    expect(parseItemFullQueryRs(xml).items.map((i) => i.fullName)).toEqual(['Good'])
  })
})
