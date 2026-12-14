// Live end-to-end checks for the signed-in customer and rep features:
// resale certificates, the ship-to address book, the line card and funnel
// tracking. Kept version of the throwaway checks run when each shipped
// (2026-10-16).
//
// RUNS AGAINST THE REAL SUPABASE PROJECT in .env.local. It creates throwaway
// confirmed users (e2etest-*@example.com), drives the routes on a running dev
// server with real session cookies, and deletes everything it created. It
// never runs in CI.
//
//   1. npx next dev -p 3456          (in another terminal)
//   2. E2E_LIVE=1 npm run test:e2e   (E2E_BASE_URL defaults to http://localhost:3456)
//
// Exits 1 on any failure. A crashed earlier run's leftovers are swept at start.

import { createClient } from '@supabase/supabase-js'
import { createServerClient } from '@supabase/ssr'
import { readFileSync } from 'node:fs'

if (process.env.E2E_LIVE !== '1') {
  console.error('Refusing to run: this test writes to the LIVE Supabase project. Set E2E_LIVE=1 to confirm.')
  process.exit(2)
}

for (const line of readFileSync('.env.local', 'utf8').split(/\r?\n/)) {
  const m = line.match(/^([A-Z_]+)=(.*)$/)
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '')
}
const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL
const ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
const SECRET = process.env.SUPABASE_SERVICE_ROLE_KEY
if (!URL_ || !ANON || !SECRET) {
  console.error('Missing NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY in .env.local')
  process.exit(2)
}
const HOST = (process.env.E2E_BASE_URL ?? 'http://localhost:3456').replace(/\/$/, '')
const admin = createClient(URL_, SECRET)
const anon = createClient(URL_, ANON)
const BUCKET = 'resale-certificates'
const PREFIX = 'e2etest-'
const stamp = Date.now()
const password = `T!${crypto.randomUUID()}`
const visitorId = `${PREFIX}${crypto.randomUUID()}`.slice(0, 64)

let failures = 0
let createdPrRate = false // sales tax section's temporary PR rate, removed in finally
const section = (name) => console.log(`\n${name}`)
const check = (name, ok, extra = '') => {
  if (!ok) failures++
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? '  -> ' + extra : ''}`)
}
// Count HTML attributes only: the RSC payload repeats className strings.
const count = (html, s) => html.split(s).length - 1

async function cleanupUser(id) {
  const { data: objs } = await admin.storage.from(BUCKET).list(id)
  if (objs?.length) await admin.storage.from(BUCKET).remove(objs.map((o) => `${id}/${o.name}`))
  await admin.from('resale_certificates').delete().eq('user_id', id)
  await admin.from('customer_addresses').delete().eq('user_id', id)
  await admin.auth.admin.deleteUser(id)
}

async function cleanupCustomerProfiles() {
  await admin.from('customers').delete().like('email', `${PREFIX}%@example.com`)
}

async function cleanupCollections() {
  await admin.from('collections').delete().like('slug', `${PREFIX}%`) // product links cascade
}

async function sweepLeftovers() {
  const { data } = await admin.auth.admin.listUsers({ perPage: 1000 })
  const stale = (data?.users ?? []).filter((u) => u.email?.startsWith(PREFIX) && u.email.endsWith('@example.com'))
  for (const u of stale) await cleanupUser(u.id)
  await cleanupCustomerProfiles()
  await cleanupCollections()
  await admin.from('analytics_events').delete().like('visitor_id', `${PREFIX}%`)
  await admin.from('sales_tax_states').delete().eq('state', 'PR').eq('updated_by', 'e2e')
  return stale.length
}

const users = []
async function signIn(label, appMeta = {}) {
  const email = `${PREFIX}${label}-${stamp}@example.com`
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, app_metadata: appMeta })
  if (error) throw error
  users.push(data.user.id)
  const jar = new Map()
  const ssr = createServerClient(URL_, ANON, {
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (cs) => cs.forEach(({ name, value }) => jar.set(name, value)),
    },
  })
  const { error: se } = await ssr.auth.signInWithPassword({ email, password })
  if (se) throw se
  const cookie = [...jar].map(([n, v]) => `${n}=${v}`).join('; ')
  const call = async (method, path, body) => {
    const res = await fetch(HOST + path, {
      method,
      redirect: 'manual',
      headers: { 'Content-Type': 'application/json', cookie },
      body: body ? JSON.stringify(body) : undefined,
    })
    const text = await res.text()
    let json = null
    try { json = JSON.parse(text) } catch {}
    return { status: res.status, json, text, location: res.headers.get('location') }
  }
  return { id: data.user.id, email, call }
}

try {
  try {
    await fetch(HOST, { method: 'HEAD' })
  } catch {
    console.error(`No server at ${HOST}. Start one with: npx next dev -p 3456`)
    process.exit(2)
  }
  const swept = await sweepLeftovers()
  if (swept) console.log(`(swept ${swept} leftover test user(s) from an earlier run)`)

  const a = await signIn('a')
  const b = await signIn('b')

  // ── Resale certificates ──────────────────────────────────────────────────
  section('Resale certificates')
  let r = await fetch(`${HOST}/api/account/resale-certificate`)
  check('GET without session is 401', r.status === 401, `got ${r.status}`)
  let x = await a.call('POST', '/api/account/resale-certificate', { action: 'prepare', filename: 'Seller Permit.pdf' })
  const prep = x.json
  check('prepare gives a path in the caller\'s folder', x.status === 200 && prep?.path?.startsWith(`${a.id}/`), JSON.stringify(x.json))
  x = await a.call('POST', '/api/account/resale-certificate', { action: 'save', path: prep.path, state: 'CA', permitNumber: '1' })
  check('save before the upload finishes is refused', x.status === 400, `got ${x.status}`)
  const pdf = new Blob(['%PDF-1.4\n% e2etest\n%%EOF\n'], { type: 'application/pdf' })
  const { error: upErr } = await anon.storage.from(BUCKET).uploadToSignedUrl(prep.path, prep.token, pdf, { contentType: 'application/pdf' })
  check('signed upload into the private bucket', !upErr, upErr?.message)
  x = await a.call('POST', '/api/account/resale-certificate', { action: 'save', path: prep.path, fileName: 'Seller Permit.pdf', state: 'ca', permitNumber: 'SR-1', expiresOn: '2027-06-30' })
  check('save valid certificate (pending, state uppercased, no file_path leaked)', x.status === 200 && x.json?.certificate?.status === 'pending' && x.json.certificate.state === 'CA' && !('file_path' in x.json.certificate), x.text.slice(0, 200))
  x = await b.call('POST', '/api/account/resale-certificate', { action: 'save', path: prep.path, state: 'CA', permitNumber: '1' })
  check("another customer can't claim that file", x.status === 400, `got ${x.status}`)
  x = await b.call('GET', '/api/account/resale-certificate')
  check("another customer doesn't see it", x.status === 200 && x.json?.certificate === null, x.text.slice(0, 200))
  const { error: dlErr } = await anon.storage.from(BUCKET).download(prep.path)
  check('anon key cannot download the file', !!dlErr)
  const pub = await fetch(anon.storage.from(BUCKET).getPublicUrl(prep.path).data.publicUrl)
  check('public URL does not serve the file', pub.status >= 400, `got ${pub.status}`)
  const { data: anonCerts } = await anon.from('resale_certificates').select('id')
  check('anon key reads 0 certificate rows', (anonCerts ?? []).length === 0)

  // ── Address book ─────────────────────────────────────────────────────────
  section('Ship-to address book')
  x = await a.call('POST', '/api/account/addresses', { label: 'Main', address1: '12 Main St', city: 'Austin', state: 'tx', zip: '78701' })
  check('first address saved as default', x.status === 200 && x.json?.addresses?.[0]?.is_default === true && x.json.addresses[0].state === 'TX', x.text.slice(0, 200))
  const firstId = x.json?.addresses?.[0]?.id
  x = await a.call('POST', '/api/account/addresses', { address1: '9 Oak Ave', city: 'Dallas', state: 'TX', zip: '75201' })
  const secondId = x.json?.addresses?.find((q) => q.id !== firstId)?.id
  x = await a.call('PATCH', '/api/account/addresses', { id: secondId, setDefault: true })
  check('set default leaves exactly one default', x.json?.addresses?.filter((q) => q.is_default).length === 1 && x.json.addresses.find((q) => q.is_default)?.id === secondId)
  for (const [verb, call] of [
    ['view', () => b.call('GET', '/api/account/addresses')],
    ['set default', () => b.call('PATCH', '/api/account/addresses', { id: firstId, setDefault: true })],
    ['edit', () => b.call('PATCH', '/api/account/addresses', { id: firstId, address1: 'hijack', city: 'x', state: 'x', zip: '1' })],
    ['delete', () => b.call('DELETE', `/api/account/addresses?id=${firstId}`)],
  ]) {
    const res = await call()
    const ok = verb === 'view' ? res.status === 200 && res.json?.addresses?.length === 0 : res.status === 404
    check(`another customer can't ${verb} it`, ok, `got ${res.status}`)
  }
  x = await a.call('DELETE', `/api/account/addresses?id=${secondId}`)
  check('deleting the default promotes the remaining address', x.json?.addresses?.length === 1 && x.json.addresses[0].id === firstId && x.json.addresses[0].is_default, x.text.slice(0, 200))

  // ── Line card (rep) ──────────────────────────────────────────────────────
  section('Line card')
  const rep = await signIn('rep', { role: 'rep' })
  x = await a.call('GET', '/rep/line-card')
  check('a customer is redirected away from /rep/line-card', x.status >= 300 && x.status < 400)
  x = await rep.call('GET', '/admin/line-card')
  check("a rep can't open /admin/line-card", x.status >= 300 && x.status < 400)
  x = await rep.call('GET', '/rep/quotes')
  check('a rep sees My Quotes (a new rep has none)', x.status === 200 && x.text.includes('My Quotes') && x.text.includes('No quotes credited to you yet'), `got ${x.status}`)
  x = await a.call('GET', '/rep/quotes')
  check('a customer is redirected away from /rep/quotes', x.status >= 300 && x.status < 400)
  x = await rep.call('GET', '/admin/reps')
  check("a rep can't open /admin/reps", x.status >= 300 && x.status < 400)
  x = await rep.call('GET', '/rep')
  check('the rep home links to My Quotes', x.text.includes('href="/rep/quotes"'))
  const { data: cat } = await admin.from('categories').select('id, slug').order('display_order').limit(1).single()
  const { data: visible } = await admin.from('products').select('id').eq('category_id', cat.id).eq('is_active', true).eq('manually_hidden', false).gt('price_cents', 0)
  x = await rep.call('GET', `/rep/line-card?cat=${cat.slug}`)
  check(`card count matches the DB for ${cat.slug} (${visible.length})`, count(x.text, 'class="flex break-inside-avoid flex-col') === visible.length, `page ${count(x.text, 'class="flex break-inside-avoid flex-col')}`)
  x = await rep.call('GET', `/rep/line-card?cat=${cat.slug}&hideprices=1`)
  check('hide prices removes every price', count(x.text, 'class="text-sm font-bold">$') === 0)
  check('no QR codes unless asked', count(x.text, 'data-qr-url="') === 0)
  x = await rep.call('GET', `/rep/line-card?cat=${cat.slug}&qr=1`)
  const qrUrls = [...x.text.matchAll(/data-qr-url="([^"]+)"/g)].map((m) => m[1])
  const expectedUrls = new Set(visible.map((p) => `https://lyusa.app/product/${p.id}?src=qr`))
  check(`qr=1 puts one QR per card, each linking to that product, tagged ?src=qr (${visible.length})`, qrUrls.length === visible.length && qrUrls.every((u) => expectedUrls.has(u)) && new Set(qrUrls).size === qrUrls.length, `${qrUrls.length} codes`)
  const sample = await fetch(qrUrls[0], { redirect: 'manual' })
  check('a QR target URL is a live page on the site', sample.status < 400, `${qrUrls[0]} -> ${sample.status}`)

  // ── Priced line cards and customer pricing ───────────────────────────────
  section('Pricing (line card, price list, cart)')
  // The exact function an order uses (Node runs the .ts directly).
  // The exact function an order charges with: since 2026-12-02 a tier with a
  // case_multiplier prices from the case price (never above the catalog
  // price), else it's a percent off.
  const { tierUnitPriceCents } = await import('../lib/order-rules.ts')
  const prices = (html) => [...html.matchAll(/class="text-sm font-bold">\$([0-9.]+)</g)].map((m) => Math.round(Number(m[1]) * 100))
  const { data: tier } = await admin.from('price_tiers').select('code, label, discount_percent, case_multiplier').eq('active', true).gt('discount_percent', 0).order('display_order').limit(1).single()
  const rule = { discountPct: Number(tier.discount_percent), caseMultiplier: Number(tier.case_multiplier) > 0 ? Number(tier.case_multiplier) : null }
  const sellable = () => admin.from('products').select('id, sku, price_cents, case_price_cents').eq('is_active', true).eq('manually_hidden', false).gt('price_cents', 0).is('volume_tiers', null).order('sku')
  const { data: withCase } = await sellable().gt('case_price_cents', 0).limit(2)
  const { data: noCase } = await sellable().is('case_price_cents', null).limit(1)
  const samples = [...(withCase ?? []), ...(noCase ?? [])]
  const cardPrice = async (sku, price) => prices((await rep.call('GET', `/rep/line-card?skus=${encodeURIComponent(sku)}${price ? `&price=${price}` : ''}`)).text)[0]
  const seen = []
  for (const p of samples) seen.push({ sku: p.sku, catalog: await cardPrice(p.sku), tier: await cardPrice(p.sku, `tier:${tier.code}`), want: tierUnitPriceCents(p.price_cents, p.case_price_cents, rule), price: p.price_cents })
  check(
    `${tier.label} tier card = the order's own tier price, with and without a case price (${samples.length} products)`,
    seen.length >= 2 && seen.every((s) => s.catalog === s.price && s.tier === s.want),
    JSON.stringify(seen),
  )
  x = await rep.call('GET', `/rep/line-card?cat=${cat.slug}&price=tier:${tier.code}`)
  check('the header says what it is priced at', x.text.includes(`Prices for ${tier.label} tier`))
  const catalogPrices = prices((await rep.call('GET', `/rep/line-card?cat=${cat.slug}`)).text)
  x = await rep.call('GET', `/rep/line-card?cat=${cat.slug}&price=tier:not_a_tier`)
  check('an unknown tier falls back to catalog price', catalogPrices.length > 0 && JSON.stringify(prices(x.text)) === JSON.stringify(catalogPrices))

  // A customer with a tier: the cart preview, the priced line card and the
  // order rule must all agree. Since 2026-12-07 (prices_require_tier) a
  // signed-in customer WITHOUT a tier gets no prices at all, flat discount or not.
  const product = samples[0]
  const want = tierUnitPriceCents(product.price_cents, product.case_price_cents, rule)
  const { data: gate } = await admin.from('display_settings').select('prices_require_tier').eq('id', 1).single()
  const { data: prof, error: profErr } = await admin.from('customers').insert({ email: a.email, name: 'E2E Tier', discount_percent: 15, price_tier_code: tier.code }).select('id').single()
  if (profErr) throw profErr
  const reprice = (who) => who.call('POST', '/api/cart/reprice', { items: [{ productId: product.id, qty: 1 }] })
  x = await reprice(a)
  check(`cart shows a ${tier.label} customer their tier price`, x.json?.prices?.[product.id] === want, `${x.json?.prices?.[product.id]} vs ${want}`)
  x = await reprice(b)
  check(
    gate?.prices_require_tier ? 'a customer without a tier gets no prices' : "another customer doesn't get that tier",
    gate?.prices_require_tier ? x.json?.pricesHidden === true && Object.keys(x.json?.prices ?? {}).length === 0 : x.json?.prices?.[product.id] === product.price_cents,
    JSON.stringify(x.json?.prices),
  )
  if (gate?.prices_require_tier) {
    await admin.from('customers').update({ price_tier_code: null }).eq('id', prof.id)
    x = await reprice(a)
    check('a flat discount without a tier shows no prices either', x.json?.pricesHidden === true, JSON.stringify(x.json?.prices))
    await admin.from('customers').update({ price_tier_code: tier.code }).eq('id', prof.id)
  }
  x = await rep.call('GET', `/rep/line-card?skus=${encodeURIComponent(product.sku)}&price=customer:${prof.id}`)
  check('a customer-priced line card matches the cart', prices(x.text)[0] === want && x.text.includes(`E2E Tier (${tier.label} tier`), `${prices(x.text)[0]} vs ${want}`)

  // ── Collections ──────────────────────────────────────────────────────────
  section('Collections')
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
  const yesterday = new Date(Date.parse(today + 'T12:00:00Z') - 864e5).toISOString().slice(0, 10)
  const { data: shown } = await admin.from('products').select('id, sku').eq('is_active', true).eq('manually_hidden', false).gt('price_cents', 0).order('id', { ascending: false }).limit(2)
  const { data: hiddenP } = await admin.from('products').select('id, sku').eq('manually_hidden', true).limit(1).single()
  const slug = `${PREFIX}${stamp}`
  const { data: coll, error: collErr } = await admin.from('collections').insert({ slug, name: 'E2E Test Collection', description: 'e2e' }).select('id').single()
  if (collErr) throw collErr
  // Order: second visible, hidden, first visible. Expect the page to show [shown[1], shown[0]].
  await admin.from('collection_products').insert([
    { collection_id: coll.id, product_id: shown[1].id, position: 0 },
    { collection_id: coll.id, product_id: hiddenP.id, position: 1 },
    { collection_id: coll.id, product_id: shown[0].id, position: 2 },
  ])
  const page = async () => {
    const res = await fetch(`${HOST}/collections/${slug}`)
    return { status: res.status, html: await res.text() }
  }
  const firstAt = (html, id) => html.indexOf(`href="/product/${id}"`)
  let pg = await page()
  check('a live collection page loads for a guest', pg.status === 200 && pg.html.includes('E2E Test Collection'), `got ${pg.status}`)
  check('it shows the visible products in the chosen order', firstAt(pg.html, shown[1].id) > -1 && firstAt(pg.html, shown[0].id) > firstAt(pg.html, shown[1].id))
  check('a hidden product in the collection is not shown', firstAt(pg.html, hiddenP.id) === -1)
  let home = await (await fetch(`${HOST}/`)).text()
  check('the live collection is in the catalog menu', home.includes(`href="/collections/${slug}"`))
  const stripCard = (html) => html.match(new RegExp(`data-collection-card="${slug}"[\\s\\S]*?</a>`))?.[0] ?? ''
  check('the homepage strip shows it, counting only visible products (2)', /\b2(<!-- -->)? (<!-- -->)?products\b/.test(stripCard(home)), stripCard(home).slice(-160))
  const filtered = await (await fetch(`${HOST}/?category=${cat.slug}`)).text()
  check('the strip is hidden on a filtered view', !filtered.includes(`data-collection-card="${slug}"`))
  const cover = `https://res.cloudinary.com/demo/image/upload/${PREFIX}cover.jpg`
  await admin.from('collections').update({ cover_image_url: cover }).eq('id', coll.id)
  home = await (await fetch(`${HOST}/`)).text()
  check('a cover image replaces the mosaic', stripCard(home).includes('/e2etest-cover.jpg'), stripCard(home).slice(0, 300))
  const { error: badCover } = await admin.from('collections').update({ cover_image_url: 'javascript:alert(1)' }).eq('id', coll.id)
  check('the database refuses a non-https cover', !!badCover)
  x = await rep.call('GET', `/rep/line-card?collection=${slug}`)
  check('line card ?collection= prints its visible products', count(x.text, 'class="flex break-inside-avoid flex-col') === 2 && x.text.includes('E2E Test Collection'))

  await admin.from('collections').update({ ends_on: yesterday }).eq('id', coll.id)
  pg = await page()
  home = await (await fetch(`${HOST}/`)).text()
  check('after its end date it 404s and leaves the menu and the strip', pg.status === 404 && !home.includes(`href="/collections/${slug}"`) && !home.includes(`data-collection-card="${slug}"`), `got ${pg.status}`)
  await admin.from('collections').update({ ends_on: null, starts_on: today }).eq('id', coll.id)
  check('a window starting today is live', (await page()).status === 200)
  await admin.from('collections').update({ is_active: false }).eq('id', coll.id)
  check('switched off, it 404s', (await page()).status === 404)
  check('an unknown or malformed slug 404s', (await fetch(`${HOST}/collections/nope-${stamp}`)).status === 404 && (await fetch(`${HOST}/collections/..%2Fadmin`)).status === 404)
  const { data: anonColl } = await anon.from('collections').select('id')
  check('anon key reads 0 collection rows (server-read only)', (anonColl ?? []).length === 0)

  // ── Sales tax estimate (lib/sales-tax.ts, migration 0066) ─────────────────
  // Uses Puerto Rico, which no order has ever shipped to, and only if nobody
  // has set a real PR rate. The temporary rate is removed in `finally`.
  section('Sales tax estimate')
  const { data: realPr } = await admin.from('sales_tax_states').select('state').eq('state', 'PR').maybeSingle()
  if (realPr) {
    check('PR has a real rate set; skipped so it is not overwritten', true)
  } else {
    const estimate = async (who, body) => {
      const res = who
        ? await who.call('POST', '/api/cart/tax-estimate', body)
        : await fetch(`${HOST}/api/cart/tax-estimate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, json: await r.json() }))
      return res.json?.tax ?? null
    }
    let t = await estimate(null, { shipState: 'PR', subtotalCents: 10_000 })
    check('no rate set: not collected, $0', t?.exemptReason === 'not_collected' && t.taxCents === 0, JSON.stringify(t))

    createdPrRate = true
    await admin.from('sales_tax_states').insert({ state: 'PR', rate_percent: 10, is_active: true, note: 'e2e test', updated_by: 'e2e' })
    t = await estimate(null, { shipState: 'puerto rico', subtotalCents: 10_005 })
    check('active rate: a guest is taxed, rounded half up (10% of $100.05 = $10.01)', t?.taxCents === 1001 && t.state === 'PR' && t.ratePercent === 10, JSON.stringify(t))

    await admin.from('resale_certificates').insert([
      { user_id: b.id, email: b.email, file_path: `${b.id}/${PREFIX}tax.pdf`, state: 'PR', permit_number: 'E2E-1', status: 'verified' },
      { user_id: a.id, email: a.email, file_path: `${a.id}/${PREFIX}tax.pdf`, state: 'PR', permit_number: 'E2E-2', status: 'pending' },
    ])
    t = await estimate(b, { shipState: 'PR', subtotalCents: 10_000 })
    check('signed in with a verified certificate for the state: exempt', t?.exemptReason === 'resale_certificate' && t.taxCents === 0, JSON.stringify(t))
    t = await estimate(null, { shipState: 'PR', subtotalCents: 10_000, email: b.email })
    check("a guest typing that customer's email is still taxed", t?.taxCents === 1000 && !t.exemptReason, JSON.stringify(t))
    t = await estimate(a, { shipState: 'PR', subtotalCents: 10_000, email: b.email })
    check("a customer typing someone else's email is still taxed", t?.taxCents === 1000 && !t.exemptReason, JSON.stringify(t))
    t = await estimate(rep, { shipState: 'PR', subtotalCents: 10_000, email: b.email })
    check('a rep pricing for that customer gets the exemption', t?.exemptReason === 'resale_certificate', JSON.stringify(t))
    t = await estimate(a, { shipState: 'PR', subtotalCents: 10_000 })
    check('a pending certificate is taxed and flagged', t?.taxCents === 1000 && t.certificatePending === true, JSON.stringify(t))
    t = await estimate(b, { shipState: 'CA', subtotalCents: 10_000 })
    check('a certificate for another state does not exempt', t?.exemptReason !== 'resale_certificate', JSON.stringify(t))
    const bad = await fetch(`${HOST}/api/cart/tax-estimate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ shipState: 'PR', subtotalCents: -5 }) })
    check('a negative subtotal is refused', bad.status === 400, `got ${bad.status}`)
    const { data: anonRates } = await anon.from('sales_tax_states').select('state')
    check('anon key reads 0 rate rows (server-read only)', (anonRates ?? []).length === 0)
  }

  // ── Search typo ─────────────────────────────────────────────────────────
  // A correctable typo 500'd from 2026-11-06 to -11 (pageUrl() called before
  // urlState was declared in app/(catalog)/page.tsx). Since 2026-12-10
  // (typo-forgiving search) it shows the corrected results with a "Search
  // exactly for" link instead of a "Did you mean" link.
  section('Search typo suggestion')
  const typo = await fetch(`${HOST}/?q=ribbn`)
  const typoHtml = await typo.text()
  const typoText = typoHtml.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')
  check('a correctable typo loads (no 500)', typo.status === 200, String(typo.status))
  check('it shows results for "ribbon"', /\d+ products? for “ ?ribbon ?”/.test(typoText) && /Search exactly for/.test(typoText) && /exact=1/.test(typoHtml), typoText.slice(0, 200))

  // ── Funnel tracking ──────────────────────────────────────────────────────
  section('Funnel tracking')
  for (const type of ['add_to_cart', 'cart_view', 'quote_submitted']) {
    await fetch(`${HOST}/api/track`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type, visitorId }) })
  }
  const { data: events } = await admin.from('analytics_events').select('type').eq('visitor_id', visitorId)
  check('all three funnel steps stored with the visitor id', new Set((events ?? []).map((e) => e.type)).size === 3, JSON.stringify(events))
  const { data: someProduct } = await admin.from('products').select('id').eq('is_active', true).eq('manually_hidden', false).limit(1).single()
  await fetch(`${HOST}/api/track`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'view', productId: someProduct.id, visitorId, source: 'qr' }) })
  await fetch(`${HOST}/api/track`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'view', productId: someProduct.id, visitorId, source: 'billboard' }) })
  const { data: views } = await admin.from('analytics_events').select('source').eq('visitor_id', visitorId).eq('type', 'view').order('id')
  check('a QR scan is stored with source qr; an unknown source is dropped', JSON.stringify((views ?? []).map((v) => v.source)) === '["qr",null]', JSON.stringify(views))
} catch (e) {
  failures++
  console.log(`\nERROR ${e.message}`)
} finally {
  if (createdPrRate) await admin.from('sales_tax_states').delete().eq('state', 'PR').eq('updated_by', 'e2e')
  for (const id of users) await cleanupUser(id)
  await cleanupCustomerProfiles()
  await cleanupCollections()
  await admin.from('analytics_events').delete().like('visitor_id', `${PREFIX}%`)
  const { data } = await admin.auth.admin.listUsers({ perPage: 1000 })
  const left = (data?.users ?? []).filter((u) => u.email?.startsWith(PREFIX)).length
  console.log(`\ncleanup: ${left} test user(s) left`)
  console.log(failures ? `\n${failures} FAILED` : '\nall passed')
  process.exit(failures || left ? 1 : 0)
}
