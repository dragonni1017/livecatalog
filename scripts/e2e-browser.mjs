// Live browser checks for signed-in pages: a real Chrome (playwright-core,
// using the installed Chrome — no browser download) driven with real
// sessions. Covers what the fetch-based scripts/e2e-live.mjs can't see:
// client-side header state, the cart's saved addresses, sign-out, the rep
// tier switcher, saved orders (units, custom prices, the whole form, resumed
// in a fresh browser), a rep's customers (QuickBooks Rep code, Start an
// order, Suggest missing info), Rep codes (a rep says a code is theirs, the
// office approves or declines) and logging calls, and axe accessibility scans
// of states a plain page load misses (a cart WITH items, the /rep pages), and
// the rep and customer pages on phone-sized screens (no sideways scroll, 24 px
// tap targets).
//
// Not covered here: submitting an order (it emails the office); the order
// status page is checked with a test order written straight to the database. Admin pages
// only with E2E_ADMIN_TOTP set to the server's ADMIN_TOTP_SECRET (local dev
// server with a throwaway secret): the dashboard tile, approving / declining
// Rep code answers, and Calls that worked.
//
// RUNS AGAINST THE REAL SUPABASE PROJECT in .env.local, same as
// e2e-live.mjs: creates throwaway confirmed e2etest-*@example.com users,
// deletes them after, and sweeps leftovers from a crashed run. Never in CI.
//
//   1. npx next dev -p 3456   (or a production build; or point at the live site)
//   2. E2E_LIVE=1 npm run test:e2e:browser
//      E2E_BASE_URL=https://lyusa.app E2E_LIVE=1 npm run test:e2e:browser
//      E2E_ADMIN_TOTP=<dev server's ADMIN_TOTP_SECRET> E2E_LIVE=1 npm run test:e2e:browser
//
// Exits 1 on any failure (accessibility violations included).

import { readFileSync } from 'node:fs'
import { createHmac } from 'node:crypto'
import { createRequire } from 'node:module'
import { createClient } from '@supabase/supabase-js'
import { createServerClient } from '@supabase/ssr'
import { chromium, devices } from 'playwright-core'

if (process.env.E2E_LIVE !== '1') {
  console.error('Refusing to run: this test creates (and deletes) users on the LIVE Supabase project. Set E2E_LIVE=1 to confirm.')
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
const axeSource = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8')
const admin = createClient(URL_, SECRET)
const PREFIX = 'e2etest-'
const stamp = Date.now()
const password = `T!${crypto.randomUUID()}`

let failures = 0
const section = (name) => console.log(`\n${name}`)
const check = (name, ok, extra = '') => {
  if (!ok) failures++
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && extra ? '  -> ' + extra : ''}`)
}

async function cleanupUser(id, email) {
  await admin.from('purchase_orders').delete().eq('created_by', email) // lines cascade
  await admin.from('stock_counts').delete().eq('started_by', email) // lines cascade
  await admin.from('customer_addresses').delete().eq('user_id', id)
  await admin.from('saved_orders').delete().eq('owner_user_id', id) // items cascade
  if (email) {
    await admin.from('customer_info_suggestions').delete().eq('suggested_by', email)
    await admin.from('cart_sessions').delete().eq('email', email)
  }
  await admin.auth.admin.deleteUser(id)
}
// Test QuickBooks customers (E2E-<stamp>), Rep codes (E2E<digits>), and the
// calls, invoices and Rep code answers made for them; test orders (E2E-ORD-…).
async function cleanupQuickBooksRows() {
  await admin.from('order_requests').delete().like('reference_code', 'E2E-%') // items cascade
  await admin.from('customer_followups').delete().like('qb_customer_list_id', 'E2E-%')
  await admin.from('qb_invoices').delete().like('txn_id', 'E2E-%')
  await admin.from('qb_invoice_lines').delete().like('txn_id', 'E2E-%')
  await admin.from('customer_item_cadence').delete().like('customer_list_id', 'E2E-%')
  await admin.from('rep_code_answers').delete().like('code', 'E2E%')
  await admin.from('qb_sales_reps').delete().like('initial', 'E2E%')
  await admin.from('customer_info_suggestions').delete().like('qb_customer_list_id', 'E2E-%')
  await admin.from('customer_rep_assignments').delete().like('qb_customer_list_id', 'E2E-%')
  await admin.from('qb_customer_directory').delete().like('qb_customer_list_id', 'E2E-%')
  await admin.from('qb_rep_map').delete().like('initials', 'E2E%')
  await admin.from('newsletter_signups').delete().like('email', `${PREFIX}%`)
  await admin.from('customers').delete().like('email', `${PREFIX}%@example.com`)
  // Carts saved for emails typed into the cart (e.g. the saved-order buyer):
  // left behind, the nightly abandoned-cart email bounced off each one.
  await admin.from('cart_sessions').delete().like('email', `${PREFIX}%@example.com`)
}
async function sweepLeftovers() {
  const { data } = await admin.auth.admin.listUsers({ perPage: 1000 })
  const stale = (data?.users ?? []).filter((u) => u.email?.startsWith(PREFIX) && u.email.endsWith('@example.com'))
  for (const u of stale) await cleanupUser(u.id, u.email)
  await cleanupQuickBooksRows()
  await admin.from('shipments').delete().like('file_hash', 'e2e-po-%') // fake containers from an interrupted run
  return stale.length
}

// Same sign-in as e2e-live.mjs; the session cookies also go into the browser.
const users = []
async function signIn(label, appMeta = {}) {
  const email = `${PREFIX}${label}-${stamp}@example.com`
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, app_metadata: appMeta })
  if (error) throw error
  users.push({ id: data.user.id, email })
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
    const res = await fetch(HOST + path, { method, redirect: 'manual', headers: { 'Content-Type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined })
    return { status: res.status, json: await res.json().catch(() => null) }
  }
  return { id: data.user.id, email, call, cookies: [...jar].map(([name, value]) => ({ name, value, url: HOST })) }
}

const settle = (page, ms = 2000) => page.waitForTimeout(ms)
// Invoice pages are switched off (INVOICES_ENABLED) until the office confirms
// QuickBooks' open balances: any signed-in visitor then gets this note.
const INVOICES_PAUSED_TEXT = 'For your invoices and balance, call the office'
async function invoicesPaused(page) {
  await page.goto(HOST + '/account/invoices', { waitUntil: 'load' }); await settle(page, 1000)
  return (await page.locator('main').innerText()).includes(INVOICES_PAUSED_TEXT)
}
const headerLink = (page, name) => page.locator('header').getByRole('link', { name, exact: true })
const desktop = { viewport: { width: 1280, height: 900 } }
const mobile = { ...devices['iPhone 13'], defaultBrowserType: undefined }

// axe WCAG 2.1 A/AA + best practices; every violation is a failure.
async function scan(page, label) {
  await page.addScriptTag({ content: axeSource })
  const res = await page.evaluate(async () => await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] } }))
  const detail = res.violations.map((v) => `[${v.impact}] ${v.id} x${v.nodes.length}: ${v.nodes[0]?.target.join(' ')}`).join(' | ')
  check(`accessibility: ${label}`, res.violations.length === 0, detail)
}

// Phone-sized checks on the page as it is now: nothing wider than the screen
// (no sideways scroll), tap targets at least 24 px (WCAG 2.2 target-size), and
// axe on the Pixel. E2E_SHOTS=<folder> saves a full-page screenshot of each.
const PHONES = [['iPhone 13 Mini', { ...devices['iPhone 13 Mini'], defaultBrowserType: undefined }], ['Pixel 7', { ...devices['Pixel 7'], defaultBrowserType: undefined }]]
async function phoneChecks(page, deviceName, label) {
  const wide = await page.evaluate(() => {
    const w = window.innerWidth
    const out = []
    for (const el of document.querySelectorAll('body *')) {
      const r = el.getBoundingClientRect()
      if (r.width && r.right > w + 1) {
        let p = el.parentElement, clipped = false
        // A box inside the page that scrolls or clips (a table, a truncated name) is fine;
        // hiding overflow on body/html just cuts the content off, so it doesn't count.
        while (p && p !== document.body && p !== document.documentElement) { const o = getComputedStyle(p).overflowX; if (o === 'auto' || o === 'scroll' || o === 'hidden') { clipped = p.getBoundingClientRect().right <= w + 1; break } p = p.parentElement }
        if (!clipped) out.push(`${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''} "${(el.textContent ?? '').trim().slice(0, 30)}" right=${Math.round(r.right)}`)
      }
    }
    return { scroll: document.documentElement.scrollWidth, w, out: out.slice(0, 4) }
  })
  check(`${deviceName}: ${label} fits the screen (no sideways scroll)`, wide.scroll <= wide.w + 1 && wide.out.length === 0, `page ${wide.scroll}px on a ${wide.w}px screen; ${wide.out.join(' | ')}`)
  await page.addScriptTag({ content: axeSource })
  const t = await page.evaluate(async () => await window.axe.run(document, { runOnly: { type: 'rule', values: ['target-size'] } }))
  check(`${deviceName}: ${label} tap targets at least 24 px`, t.violations.length === 0, t.violations.flatMap((v) => v.nodes.slice(0, 4).map((x) => `${x.target.join(' ')} ${x.html.slice(0, 90)}`)).join(' | '))
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/${deviceName.replace(/ /g, '-')}-${label.replace(/ /g, '-')}.png`, fullPage: true })
  if (deviceName === 'Pixel 7') await scan(page, `phone: ${label}`)
}

// The cart's "Save order" dialog: click Save and wait for the server's answer,
// not a fixed pause (a dev server compiling the route on first use took longer
// than 2.5 s and made the next check flaky). Returns the HTTP status.
async function saveOrderAndWait(page) {
  const answered = page.waitForResponse((r) => r.url().includes('/api/saved-orders') && r.request().method() !== 'GET', { timeout: 60000 }).catch(() => null)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  const res = await answered
  await settle(page, 500)
  return res?.status() ?? null
}

async function addFirstProductToCart(page) {
  await page.goto(HOST + '/?q=bow', { waitUntil: 'load' }); await settle(page, 1500)
  await page.getByRole('button', { name: /^(Add|Backorder):/ }).first().click(); await settle(page, 500)
  await page.goto(HOST + '/cart', { waitUntil: 'load' }); await settle(page, 2500)
}

// Visible, priced products whose name gives pack and case sizes, by the same
// rule as lib/order-units.ts unitSizes (pack spec "N/pk Mbx/cs", optional
// matching "cs.N"), plus any visible priced one for a pieces line.
async function unitProducts() {
  const { data } = await admin.from('products').select('id, sku, name, image_url').eq('is_active', true).eq('manually_hidden', false).gt('price_cents', 0).ilike('name', '%/pk%bx/cs%').order('sku').limit(200)
  const ok = (data ?? []).map((p) => {
    const perPack = Number(p.name.match(/(\d+)\s*\/\s*pk/i)?.[1] ?? 0), boxes = Number(p.name.match(/(\d+)\s*bx\s*\/\s*cs/i)?.[1] ?? 0)
    const cs = p.name.match(/cs\.(\d+)([a-z]*)/i)
    return perPack > 1 && boxes > 1 && (!cs || (cs[2] === '' && Number(cs[1]) === perPack * boxes)) ? { ...p, pack: perPack, case: perPack * boxes } : null
  }).filter(Boolean)
  const { data: plain } = await admin.from('products').select('id, sku, name, image_url').eq('is_active', true).eq('manually_hidden', false).gt('price_cents', 0).not('name', 'ilike', '%/pk%').order('sku').limit(1)
  return { caseP: ok[0], packP: ok[1], pcP: plain?.[0] }
}
const cartLine = (p, qty, extra = {}) => ({ productId: p.id, sku: p.sku, name: p.name, priceCents: 0, imageUrl: p.image_url, qty, ...extra })
const cartItems = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('livecatalog_cart_v1') || '[]'))

let browser
try {
  try {
    await fetch(HOST, { method: 'HEAD' })
  } catch {
    console.error(`No server at ${HOST}. Start one with: npx next dev -p 3456`)
    process.exit(2)
  }
  browser = await chromium.launch({ channel: 'chrome' })
  // Test visitors carry the e2etest- prefix (lib/funnel.ts TEST_VISITOR_PREFIX):
  // the funnel ignores them and the cleanup below deletes their events. Before
  // 2026-12-29 each run added random visitors to the live analytics.
  const newContext = browser.newContext.bind(browser)
  browser.newContext = async (opts) => {
    const ctx = await newContext(opts)
    await ctx.addInitScript(() => { try { if (!localStorage.getItem('lyu_vid')) localStorage.setItem('lyu_vid', 'e2etest-b-' + crypto.randomUUID()) } catch {} })
    return ctx
  }
  const swept = await sweepLeftovers()
  if (swept) console.log(`(swept ${swept} leftover test user(s) from an earlier run)`)

  // ── Guest ──────────────────────────────────────────────────────────────
  section('Guest')
  for (const [view, opts] of [['desktop', desktop], ['mobile', mobile]]) {
    const ctx = await browser.newContext(opts)
    const page = await ctx.newPage()
    const addressCalls = []
    page.on('request', (r) => { if (r.url().includes('/api/account/addresses')) addressCalls.push(r.url()) })
    await addFirstProductToCart(page)
    if (view === 'desktop') {
      // Placeholder stock (lib/stock-display.ts): "In Stock" with no number;
      // a real quantity still shows.
      const { data: phP } = await admin.from('products').select('id').eq('is_active', true).eq('manually_hidden', false).eq('stock_qty', 1000).limit(1).maybeSingle()
      const { data: realP } = await admin.from('products').select('id, stock_qty').eq('is_active', true).eq('manually_hidden', false).gt('stock_qty', 0).not('stock_qty', 'in', '(999,1000)').limit(1).maybeSingle()
      if (phP && realP) {
        await page.goto(`${HOST}/product/${phP.id}`, { waitUntil: 'load' }); await settle(page)
        const phText = await page.locator('main').innerText().catch(() => '')
        await page.goto(`${HOST}/product/${realP.id}`, { waitUntil: 'load' }); await settle(page)
        const realText = await page.locator('main').innerText().catch(() => '')
        check('placeholder stock shows "In Stock" without "1000 units available"; real stock shows its number', /In Stock/i.test(phText) && !/units available/.test(phText) && realText.includes(`${realP.stock_qty} units available`), `placeholder page: ${/units available/.test(phText)}; real: ${realP.stock_qty}`)
      }
      // Rep quick start (lib/rep-guide.ts): opens signed out (it explains how
      // to sign in; the office prints it), never bounced to the rep login.
      await page.goto(HOST + '/rep/guide', { waitUntil: 'load' }); await settle(page)
      check('rep quick start opens signed out, with its sections', !/\/rep\/login/.test(page.url()) && await page.getByRole('heading', { name: 'Rep quick start' }).count() === 1 && await page.getByRole('heading', { name: 'Place an order for a customer' }).count() === 1, page.url())
      await scan(page, '/rep/guide (signed out)')
      // The cart step records who opened it (lib/track.ts CartAudience), under
      // the test visitor prefix (so it's never counted and is cleaned up).
      const vid = await page.evaluate(() => { try { return localStorage.getItem('lyu_vid') } catch { return null } })
      let cv = null
      for (let i = 0; i < 10 && !cv; i++) {
        const { data } = await admin.from('analytics_events').select('source').eq('visitor_id', vid ?? '').eq('type', 'cart_view').limit(1)
        cv = data?.[0] ?? null
        if (!cv) await settle(page, 500)
      }
      check('opening the cart as a guest is recorded as "guest", under the test visitor prefix', !!vid?.startsWith('e2etest-b-') && cv?.source === 'guest', `${vid} ${JSON.stringify(cv)}`)
      // Every word finds something, never together: results for the narrower
      // word, saying what was left out (lib/search-forgive.ts, 2026-12-23).
      // ('double tape': no product has both words, even in descriptions, on 2026-12-23.)
      await page.goto(HOST + '/?q=double+tape', { waitUntil: 'load' }); await settle(page)
      const note = await page.getByText(/No products match all of .double tape., so these leave out .double./).count()
      check('two-word search with no exact match shows the narrower results, saying what was left out', note === 1, `note ${note}`)
      check('header shows Login when signed out', await headerLink(page, 'Login').count() === 1)
      check('signed-out cart makes no saved-address request', addressCalls.length === 0)
    }
    await scan(page, `cart with an item (${view})`)
    await ctx.close()
  }
  // Footer "New arrivals by email" (migration 0110): signs up, stored once.
  // The route allows 5 signups an hour per connection: each run gets its own
  // visitor address (honoured locally; Vercel sets its own on the live site),
  // and a "Too many tries" refusal is reported as skipped, not a failure.
  {
    const ctx = await browser.newContext({ ...desktop, extraHTTPHeaders: { 'x-forwarded-for': `10.${stamp % 250}.${Math.floor(stamp / 250) % 250}.7` } })
    const page = await ctx.newPage()
    await page.goto(HOST + '/', { waitUntil: 'load' }); await settle(page)
    const newsEmail = `${PREFIX}news-${stamp}@example.com`
    await page.getByLabel('Email for new-arrival news').fill(newsEmail)
    await page.getByRole('button', { name: 'Sign up' }).click()
    await page.getByText(/Thanks, you're on the list\.|Too many tries/).first().waitFor({ timeout: 15000 }).catch(() => {})
    if (await page.getByText('Too many tries').count()) {
      console.log('  SKIP  newsletter signup: rate-limited (5 an hour per connection; back-to-back runs)')
    } else {
      check('footer newsletter signup thanks them', await page.getByText("Thanks, you're on the list.").count() === 1)
      const { data: news, error: newsErr } = await admin.from('newsletter_signups').select('email, source').eq('email', newsEmail)
      check('newsletter signup stored once, from the footer', !newsErr && news?.length === 1 && news[0].source === 'footer', newsErr?.message ?? JSON.stringify(news))
    }
    await scan(page, 'footer newsletter signed up')
    await ctx.close()
  }
  // Side-by-side comparison (/compare, lib/compare.ts): two products from
  // their pages, the table, removing one, and the page on a phone.
  {
    const { caseP, pcP } = await unitProducts()
    if (caseP && pcP) {
      const ctx = await browser.newContext(desktop)
      const page = await ctx.newPage()
      const errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      for (const p of [caseP, pcP]) {
        await page.goto(HOST + `/product/${p.id}`, { waitUntil: 'load' }); await settle(page)
        await page.getByRole('button', { name: 'Compare', exact: true }).click()
      }
      check('product page: Compare button marks it in the comparison', await page.getByRole('button', { name: 'In comparison' }).getAttribute('aria-pressed') === 'true')
      await page.getByRole('link', { name: /Compare 2 products/ }).click()
      await page.waitForURL(/\/compare\?ids=/, { timeout: 30000 }).catch(() => {})
      await settle(page)
      const heads = await page.locator('thead th[scope="col"]').count()
      check('compare page shows both products side by side', heads === 2, `${heads} columns`)
      check('compare page lists the case size to order by', (await page.getByRole('row', { name: /^Order by/ }).innerText()).includes(`Case of ${caseP.case}`))
      await scan(page, 'compare page (2 products)')
      const twoUrl = page.url()
      await page.getByRole('button', { name: /^Remove .* from the comparison$/ }).first().click()
      await page.waitForFunction(() => document.querySelectorAll('thead th[scope="col"]').length === 1, null, { timeout: 15000 }).catch(() => {})
      check('removing one leaves the other', await page.locator('thead th[scope="col"]').count() === 1)
      await page.goto(HOST + '/compare?ids=nope-not-real', { waitUntil: 'load' }); await settle(page)
      check('a link with unknown ids shows the empty state', await page.getByText('No products to compare yet.').count() === 1)
      // From the listing: the Compare checkbox on two product cards.
      await page.evaluate(() => localStorage.removeItem('compare_v1'))
      await page.goto(HOST + '/?q=bow', { waitUntil: 'load' }); await settle(page, 1500)
      const boxes = page.getByRole('checkbox', { name: /^Compare / })
      await boxes.nth(0).check(); await boxes.nth(1).check()
      check('product cards: two Compare boxes ticked', await boxes.nth(0).isChecked() && await boxes.nth(1).isChecked())
      await page.getByRole('link', { name: /^View 2/ }).first().click()
      await page.waitForURL(/\/compare\?ids=/, { timeout: 30000 }).catch(() => {}); await settle(page)
      check('the card link opens both products side by side', await page.locator('thead th[scope="col"]').count() === 2)
      check('no page errors (compare)', errors.length === 0, errors.join(' | '))
      await ctx.close()
      const [deviceName, device] = PHONES[0]
      const pctx = await browser.newContext(device)
      const pp = await pctx.newPage()
      await pp.goto(twoUrl, { waitUntil: 'load' }); await settle(pp)
      await phoneChecks(pp, deviceName, 'compare page')
      await pctx.close()
    } else {
      check('found products to compare', false, 'no visible priced pack/case and piece products')
    }
  }

  // ── Customer ───────────────────────────────────────────────────────────
  section('Customer')
  const cust = await signIn('browser-cust')
  const saved = await cust.call('POST', '/api/account/addresses', { label: 'Main', address1: '12 Main St', city: 'Austin', state: 'TX', zip: '78701' })
  check('saved address created', saved.status === 200, `got ${saved.status}`)
  {
    const ctx = await browser.newContext(desktop)
    await ctx.addCookies(cust.cookies)
    const page = await ctx.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto(HOST + '/', { waitUntil: 'load' }); await settle(page)
    check('header shows Account, not Login', await headerLink(page, 'Account').count() === 1 && await headerLink(page, 'Login').count() === 0)
    check('no rep tier switcher for a customer', await page.locator('header select').count() === 0)
    check('desktop search hint is the full one', await page.getByRole('searchbox', { name: 'Search products by name or SKU' }).getAttribute('placeholder').catch(() => null) === 'Search by name or SKU...')
    await addFirstProductToCart(page)
    check('no rep custom price for a customer', await page.getByRole('button', { name: 'Custom price for this order' }).count() === 0)
    check('cart offers the saved address', await page.getByLabel('Ship to a saved address').count() === 1)
    check('cart prefills the default address', await page.getByLabel('Ship to — address *').inputValue() === '12 Main St' && await page.getByLabel('City *').inputValue() === 'Austin')
    check("customer's checkout has no rep fields", await page.getByLabel('Placed by (rep)').count() === 0 && await page.getByLabel('CC sales rep (email)').count() === 0)
    check('the rep list is refused to a customer (401)', (await cust.call('GET', '/api/reps')).status === 401)
    await scan(page, 'signed-in cart with a saved address')
    await page.goto(HOST + '/account', { waitUntil: 'load' }); await settle(page)
    check('/account opens', new URL(page.url()).pathname === '/account', `ended at ${page.url()}`)
    await page.getByRole('button', { name: 'Sign out' }).click()
    await page.waitForURL((u) => u.pathname === '/', { timeout: 15000 }).catch(() => {})
    await settle(page, 2500)
    check('after sign-out the header shows Login', await headerLink(page, 'Login').count() === 1 && await headerLink(page, 'Account').count() === 0)
    await page.goto(HOST + '/cart', { waitUntil: 'load' }); await settle(page)
    check('after sign-out the cart stops offering saved addresses', await page.getByLabel('Ship to a saved address').count() === 0)
    check('no page errors', errors.length === 0, errors.join(' | '))
    await ctx.close()
  }

  // ── Rep ────────────────────────────────────────────────────────────────
  section('Rep')
  const rep = await signIn('browser-rep', { role: 'rep' })
  for (const [view, opts] of [['desktop', desktop], ['mobile', mobile]]) {
    const ctx = await browser.newContext(opts)
    await ctx.addCookies(rep.cookies)
    const page = await ctx.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    if (view === 'desktop') {
      await page.goto(HOST + '/', { waitUntil: 'load' }); await settle(page)
      check('header shows the tier switcher', await page.locator('header select:visible').count() === 1)
      check('header links the rep email', await page.locator('header').getByRole('link', { name: rep.email }).count() === 1)
      await page.goto(HOST + '/?q=bow', { waitUntil: 'load' }); await settle(page, 1500)
      check('Add buttons offer a custom price', await page.getByRole('button', { name: 'Custom price for this order' }).count() > 0)
    }
    for (const path of ['/rep', '/rep/quotes', '/rep/line-card']) {
      const res = await page.goto(HOST + path, { waitUntil: 'load', timeout: 60000 }); await settle(page)
      if (view === 'desktop') check(`${path} opens for a rep`, new URL(page.url()).pathname === path && (res?.status() ?? 0) < 400, `ended at ${page.url()} (${res?.status()})`)
      await scan(page, `${path} (${view})`)
    }
    check(`no page errors (${view})`, errors.length === 0, errors.join(' | '))
    await ctx.close()
  }

  // ── Saved orders ───────────────────────────────────────────────────────
  section('Saved orders')
  {
    const { caseP, packP, pcP } = await unitProducts()
    if (!caseP || !packP || !pcP) {
      check('found visible products with pack and case sizes to test with', false, 'none found')
    } else {
      const so = await signIn('browser-saver', { role: 'rep' })
      const buyer = `${PREFIX}buyer-${stamp}@example.com`
      const ctx = await browser.newContext(desktop)
      await ctx.addCookies(so.cookies)
      const page = await ctx.newPage()
      const errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      await page.goto(HOST + '/', { waitUntil: 'load' })
      await page.evaluate((items) => localStorage.setItem('livecatalog_cart_v1', JSON.stringify(items)), [
        cartLine(caseP, caseP.case * 2, { unit: 'case', unitSize: caseP.case }),
        cartLine(packP, packP.pack * 3, { unit: 'pack', unitSize: packP.pack, isCustomPrice: true, priceCents: 199 }),
        cartLine(pcP, 5),
      ])
      await page.goto(HOST + '/cart', { waitUntil: 'load' }); await settle(page, 3500)
      await page.getByLabel('Name *').fill('Pat Buyer')
      await page.getByLabel('Email *').fill(buyer)
      await page.getByLabel('Company').fill('E2E Saved Co')
      await page.getByLabel('PO number').fill('PO-778')
      await page.getByLabel('Ship to — address *').fill('9 Test Ave')
      await page.getByLabel('City *').fill('Fresno')
      await page.locator('#shipState').selectOption('CA')
      await page.getByLabel('ZIP *').fill('93701')
      await page.getByLabel('Notes').fill('Call before delivery.')
      await page.locator('#requiredShipDate').fill('2026-12-30')
      await page.getByRole('button', { name: /^Save order/ }).click()
      check('"Customer email" defaults to the form email', (await page.getByLabel(/Customer email/).inputValue()) === buyer)
      await page.getByLabel('Name this order').fill('E2E saved order')
      const saveStatus = await saveOrderAndWait(page)
      check('saved order stored (2xx)', saveStatus >= 200 && saveStatus < 300, `got ${saveStatus}`)
      await page.getByText(/Working on:/).first().waitFor({ timeout: 15000 }).catch(() => {})
      check('saved: cart shows "Working on"', await page.getByText(/Working on:/).count() > 0)
      await scan(page, 'cart working on a saved order')
      await ctx.close()

      // Resume in a fresh browser (another device).
      const ctx2 = await browser.newContext(desktop)
      await ctx2.addCookies(so.cookies)
      const p2 = await ctx2.newPage()
      p2.on('pageerror', (e) => errors.push(e.message))
      await p2.goto(HOST + '/saved-orders', { waitUntil: 'load' }); await settle(p2)
      await scan(p2, '/saved-orders')
      await p2.getByRole('button', { name: 'Resume E2E saved order' }).click()
      await p2.waitForURL(/\/cart/, { timeout: 30000 }); await settle(p2, 4000)
      const back = Object.fromEntries((await cartItems(p2)).map((i) => [i.productId, i]))
      check('resume: case line back as 2 cases', back[caseP.id]?.unit === 'case' && back[caseP.id]?.qty === caseP.case * 2, JSON.stringify(back[caseP.id]))
      check('resume: pack line back as 3 packs with the custom $1.99', back[packP.id]?.unit === 'pack' && back[packP.id]?.qty === packP.pack * 3 && back[packP.id]?.isCustomPrice === true && back[packP.id]?.priceCents === 199, JSON.stringify(back[packP.id]))
      check("resume: pieces line back, at today's price", !back[pcP.id]?.unit && back[pcP.id]?.qty === 5 && back[pcP.id]?.priceCents > 0, JSON.stringify(back[pcP.id]))
      check('resume: notes, PO and ship-by back', (await p2.getByLabel('Notes').inputValue()) === 'Call before delivery.' && (await p2.getByLabel('PO number').inputValue()) === 'PO-778' && (await p2.locator('#requiredShipDate').inputValue()) === '2026-12-30')
      check('resume: contact and ship-to back', (await p2.getByLabel('Company').inputValue()) === 'E2E Saved Co' && (await p2.getByLabel('City *').inputValue()) === 'Fresno' && (await p2.locator('#shipState').inputValue()) === 'CA')
      await ctx2.close()

      const other = await signIn('browser-other')
      const theirs = await other.call('GET', '/api/saved-orders')
      check("another user doesn't see this saved order", theirs.status === 200 && !(theirs.json?.orders ?? []).some((o) => o.label === 'E2E saved order'), JSON.stringify(theirs.json))
      const anon = await fetch(HOST + '/api/saved-orders')
      check('saved-orders API refuses without a login (401)', anon.status === 401, `got ${anon.status}`)
      check('no page errors (saved orders)', errors.length === 0, errors.join(' | '))
    }
  }

  // ── Rep customers ──────────────────────────────────────────────────────
  section('Rep customers')
  {
    const repA = await signIn('browser-repa', { role: 'rep' })
    const repB = await signIn('browser-repb', { role: 'rep' })
    const listId = `E2E-${stamp}`, code = `E2E${String(stamp).slice(-5)}`, company = `E2E Rep Co ${String(stamp).slice(-5)}`
    const custEmail = `${PREFIX}qbcust-${stamp}@example.com`
    const ins = await Promise.all([
      admin.from('qb_customer_directory').insert({ qb_customer_list_id: listId, full_name: company, company_name: company, email: custEmail, phone: null, sales_rep: code, pulled_at: new Date().toISOString() }),
      admin.from('qb_rep_map').insert({ initials: code, rep_email: repA.email, updated_by: 'e2e' }),
    ])
    check('test QuickBooks customer + Rep code created', ins.every((r) => !r.error), ins.map((r) => r.error?.message).join(' '))
    // A past order of theirs, already converted and keyed, so its ship-to is
    // offered when the rep starts a new order (lib/customer-ship-to.ts).
    const pastRef = `E2E-SHIP-${stamp}`
    const past = await admin.from('order_requests').insert({
      reference_code: pastRef, access_token: crypto.randomUUID().replace(/-/g, ''), status: 'converted', entered_in_qb: true,
      customer_name: company, customer_email: custEmail, customer_company: company,
      ship_address1: '77 Depot Rd', ship_city: 'Fresno', ship_state: 'CA', ship_zip: '93721', subtotal_cents: 0,
    })
    check('test past order with a ship-to created', !past.error, past.error?.message)
    // Their QuickBooks invoice lines (migration 0111) for "Usually buys": the
    // pack/case product on two invoices, the pieces one on one.
    const usual = await unitProducts()
    const invLine = (txn, no, date, p, qty) => ({ txn_id: txn, line_no: no, customer_list_id: listId, txn_date: date, item_list_id: null, item_full_name: `Test:${p.sku}`, sku: p.sku, qty, amount_cents: 100 })
    const linesIns = await admin.from('qb_invoice_lines').insert([
      invLine(`E2E-INV1-${stamp}`, 1, '2026-09-01', usual.caseP, 4), invLine(`E2E-INV1-${stamp}`, 2, '2026-09-01', usual.pcP, 6),
      invLine(`E2E-INV2-${stamp}`, 1, '2026-11-01', usual.caseP, 3),
    ])
    check('test QuickBooks invoice lines created', !linesIns.error, linesIns.error?.message)
    // Their reorder rhythms (0115): the pack/case product every 30 days, last
    // bought 50 days ago (due); the pieces one last bought 10 days ago (not).
    const dayAgo = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10)
    const cadenceIns = await admin.from('customer_item_cadence').insert([
      { customer_list_id: listId, product_id: usual.caseP.id, purchases: 4, median_gap_days: 30, last_date: dayAgo(50) },
      { customer_list_id: listId, product_id: usual.pcP.id, purchases: 3, median_gap_days: 30, last_date: dayAgo(10) },
    ])
    check('test reorder rhythms created', !cadenceIns.error, cadenceIns.error?.message)
    const custPath = `/rep/customers/${encodeURIComponent(listId)}`
    const ctx = await browser.newContext(desktop)
    await ctx.addCookies(repA.cookies)
    const page = await ctx.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto(HOST + `/rep/customers?q=${encodeURIComponent(company)}`, { waitUntil: 'load' }); await settle(page)
    check('rep sees the customer (rep from the QuickBooks code)', await page.getByRole('link', { name: new RegExp(company) }).count() > 0)
    await scan(page, '/rep/customers')
    await page.goto(HOST + custPath, { waitUntil: 'load' }); await settle(page)
    check('customer page opens with the QuickBooks code', (await page.locator('body').innerText()).includes(code))
    await scan(page, 'rep customer page')

    // Suggest missing info: the phone is missing in QuickBooks.
    check('suggest box says the phone is missing', await page.getByText('QuickBooks is missing one detail for this customer.').count() > 0)
    await page.getByLabel('Phone').fill('559-010-0142')
    await page.getByRole('button', { name: 'Send to the office' }).click()
    // Wait for the list itself (the page re-renders on the server after the
    // send), not a fixed pause: a slower render made this flaky (2026-12-09).
    const waiting = page.getByRole('list', { name: 'Your suggestions for this customer' }).getByText(/Waiting for the office/)
    await waiting.first().waitFor({ timeout: 20000 }).catch(() => {})
    check('suggestion listed as waiting for the office', await waiting.count() === 1)

    // Start an order for them, save it, start again with a full cart.
    await page.getByRole('button', { name: `Start an order for ${company}` }).click()
    await page.waitForURL((u) => u.pathname === '/', { timeout: 30000 }).catch(() => {})
    await addFirstProductToCart(page)
    check('checkout starts with the customer', (await page.getByLabel('Company').inputValue()) === company && (await page.getByLabel('Email *').inputValue()) === custEmail)
    check('a rep sees "Placed by (rep)", set to them', await page.getByLabel('Placed by (rep)').inputValue().catch(() => '') === repA.email)
    check('ship-to starts at their past order address', (await page.getByLabel('City *').inputValue()) === 'Fresno' && (await page.locator('#shipState').inputValue()) === 'CA')
    const picker = page.getByLabel(`Ship to one of ${company}'s addresses`)
    check("picker lists the customer's addresses, not the rep's", await picker.count() === 1 && (await picker.innerText()).includes(`Order ${pastRef}`))
    check("no offer to save it to the rep's address book", await page.getByText('Save this address to my address book').count() === 0)
    await scan(page, 'cart: rep order with customer ship-to')
    await page.getByRole('button', { name: /^Save order/ }).click()
    const label = await page.getByLabel('Name this order').inputValue()
    check('"Save order" is named after the customer', label.startsWith(company), label)
    const repSave = await saveOrderAndWait(page)
    check('rep saved order stored (2xx)', repSave >= 200 && repSave < 300, `got ${repSave}`)
    await page.goto(HOST + custPath, { waitUntil: 'load' }); await settle(page)
    check('customer page lists the saved order', await page.getByText(label, { exact: true }).count() > 0)
    await page.getByRole('button', { name: `Start an order for ${company}` }).click()
    check('with a full cart, asks to save it first', await page.getByRole('alertdialog').count() === 1)
    await scan(page, 'rep customer page: save-first prompt')
    await page.getByRole('button', { name: 'Save current cart, then start' }).click()
    await page.waitForURL((u) => u.pathname === '/', { timeout: 30000 }).catch(() => {})
    check('the cart is empty for the new order', (await cartItems(page)).length === 0)
    const { data: savedRows } = await admin.from('saved_orders').select('id').eq('owner_user_id', repA.id)
    check('the first order was updated, not duplicated', savedRows?.length === 1, `${savedRows?.length} saved`)

    // "Due to reorder" (lib/due-to-reorder.ts): the rep home lists them, the
    // customer page flags the due item. Rhythm rows only feed rep pages, so
    // seeding them is safe.
    await page.goto(HOST + '/rep', { waitUntil: 'load' }); await settle(page)
    const dueList = await page.getByRole('list', { name: 'Customers due to reorder' }).innerText().catch(() => '')
    check('rep home: "Due to reorder" lists the customer with 1 item due', dueList.includes(company) && dueList.includes('1 item due'), JSON.stringify(dueList.slice(0, 200)))

    // "Usually buys": most-invoiced first, then start an order with them.
    await page.goto(HOST + custPath, { waitUntil: 'load' }); await settle(page)
    const usualRows = page.getByRole('region', { name: 'Usually buys' }).locator('tbody tr')
    check('"Usually buys" lists their two invoiced items, most often first', await usualRows.count() === 2 && (await usualRows.first().innerText()).includes('2 of 2'), await usualRows.first().innerText().catch(() => ''))
    check('only the late item is marked due, with its rhythm', (await usualRows.first().innerText()).includes('Due: usually every 30 days, last 50 days ago') && !(await usualRows.nth(1).innerText()).includes('Due:'))
    check('a button starts an order with just the due item', await page.getByRole('button', { name: 'Start an order with the 1 due item' }).count() === 1)
    await scan(page, 'rep customer page with Usually buys')
    await page.getByRole('button', { name: 'Start an order with 2 items' }).click()
    await page.waitForURL((u) => u.pathname === '/cart', { timeout: 30000 }).catch(() => {}); await settle(page, 2500)
    const started = Object.fromEntries((await cartItems(page)).map((i) => [i.productId, i]))
    check('the order starts with both items, one pack of the pack product', started[usual.caseP.id]?.unit === 'pack' && started[usual.caseP.id]?.qty === usual.caseP.pack && started[usual.pcP.id]?.qty === 1, JSON.stringify(started))
    check('and is for the customer', (await page.getByLabel('Company').inputValue()) === company)
    check('no page errors (rep customers)', errors.length === 0, errors.join(' | '))
    await ctx.close()

    const ctxB = await browser.newContext(desktop)
    await ctxB.addCookies(repB.cookies)
    const pb = await ctxB.newPage()
    const r404 = await pb.goto(HOST + custPath, { waitUntil: 'load' })
    check("another rep gets 'not found' for this customer", r404?.status() === 404, `got ${r404?.status()}`)
    const apiB = await repB.call('POST', '/rep/api/customer-info', { listId, phone: '559-010-0199' })
    check("another rep can't suggest info for this customer (404)", apiB.status === 404, `got ${apiB.status}`)
    await ctxB.close()
  }

  // ── Rep codes and calls ────────────────────────────────────────────────
  // Two test-only Rep codes (E2E…) whose QuickBooks name fits only this test
  // rep's login, so no real rep is ever asked about them. The rep says yes to
  // both, takes one back and says it again; the office approves one (it's a
  // test code) and declines the other; the rep then logs a call. The office
  // half needs the admin two-factor cookie: with E2E_ADMIN_TOTP (the dev
  // server's ADMIN_TOTP_SECRET) it runs in the browser, without it the
  // approval is written directly and the admin pages are skipped.
  section('Rep codes and calls')
  {
    const coder = await signIn('browser-coder', { role: 'rep' })
    const login = coder.email.split('@')[0]
    const personName = login.replace(/[^a-z]/g, '') // one word that fits only this login
    const n = String(stamp).slice(-5)
    const codeA = `E2EA${n}`, codeB = `E2EB${n}`, listId = `E2E-C${stamp}`, company = `E2E Call Co ${n}`, txn = `E2E-TXN-${stamp}`
    const now = new Date().toISOString()
    const ins = await Promise.all([
      admin.from('qb_sales_reps').insert([codeA, codeB].map((initial) => ({ initial, name: personName, is_active: true, qb_list_id: null, pulled_at: now }))),
      admin.from('qb_customer_directory').insert([
        { qb_customer_list_id: listId, full_name: company, company_name: company, email: null, phone: '559-010-0150', sales_rep: codeA, pulled_at: now },
        { qb_customer_list_id: `${listId}-B`, full_name: `${company} B`, company_name: `${company} B`, email: null, phone: null, sales_rep: codeB, pulled_at: now },
      ]),
    ])
    check('test Rep codes + customers created', ins.every((r) => !r.error), ins.map((r) => r.error?.message).join(' '))
    const ctx = await browser.newContext(desktop)
    await ctx.addCookies(coder.cookies)
    const page = await ctx.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    const answers = async () => (await admin.from('rep_code_answers').select('code, answer, decision').eq('rep_email', coder.email).order('code')).data ?? []

    await page.goto(HOST + '/rep', { waitUntil: 'load' }); await settle(page)
    const asked = await page.getByRole('list', { name: 'Rep codes to answer' }).innerText().catch(() => '')
    check('rep home asks about both test codes, with the QuickBooks name', asked.includes(codeA) && asked.includes(codeB) && asked.includes(personName), JSON.stringify(asked.slice(0, 200)))
    await scan(page, '/rep: Rep code questions')
    for (const code of [codeA, codeB]) {
      await page.getByRole('button', { name: `Yes, that's me: ${code}` }).click()
      await page.getByText(`Thanks. The office will confirm ${code} is you.`).waitFor({ timeout: 15000 }).catch(() => {}); await settle(page, 1500)
    }
    check('both yes answers saved, no decision yet', JSON.stringify(await answers()) === JSON.stringify([{ code: codeA, answer: 'yes', decision: null }, { code: codeB, answer: 'yes', decision: null }]), JSON.stringify(await answers()))
    await page.getByRole('button', { name: `Take back your answer for ${codeB}` }).click()
    // Wait for the outcome (button back, answer gone) rather than a fixed pause:
    // a slow save made a 2.5 s wait flaky.
    await page.getByRole('button', { name: `Yes, that's me: ${codeB}` }).waitFor({ timeout: 15000 }).catch(() => {})
    for (let i = 0; i < 20 && (await answers()).length !== 1; i++) await settle(page, 500)
    check('take back removes the answer and asks again', (await answers()).length === 1 && await page.getByRole('button', { name: `Yes, that's me: ${codeB}` }).count() === 1, JSON.stringify(await answers()))
    await page.getByRole('button', { name: `Yes, that's me: ${codeB}` }).click(); await settle(page, 2500)
    check('waiting list shows both codes', ((await page.getByRole('list', { name: 'Your answers waiting on the office' }).innerText().catch(() => '')).match(/E2E[AB]/g) ?? []).length === 2)
    await scan(page, '/rep: answers waiting')

    const ADMIN_TOTP = process.env.E2E_ADMIN_TOTP
    let adminCtx = null
    if (ADMIN_TOTP) {
      const boss = await signIn('browser-admin', { role: 'admin' })
      const exp = Math.floor(Date.now() / 1000) + 3600
      const sig = createHmac('sha256', ADMIN_TOTP).update(`lyusa-2fa-v1|admin|${boss.id}|${exp}`).digest('base64url')
      adminCtx = await browser.newContext(desktop)
      await adminCtx.addCookies([...boss.cookies, { name: 'lc_admin_2fa', value: `${exp}.${sig}`, url: HOST }])
      const ap = await adminCtx.newPage()
      ap.on('pageerror', (e) => errors.push(`admin: ${e.message}`))
      await ap.goto(HOST + '/admin', { waitUntil: 'load' }); await settle(ap)
      // "Waiting on others" (lib/waiting-on-people.ts): while nothing is
      // counted, the warehouse line links to the count plan.
      const { count: appliedCounts } = await admin.from('stock_counts').select('id', { count: 'exact' }).not('applied_at', 'is', null).limit(1)
      const waitingPanel = ap.getByRole('region', { name: 'Waiting on others' })
      check('dashboard "Waiting on others" (warehouse line while nothing is counted)', appliedCounts
        ? true
        : await waitingPanel.getByRole('link', { name: /No stock count applied yet/ }).count() === 1, `applied counts ${appliedCounts}`)
      await scan(ap, '/admin dashboard')
      check('dashboard tile: Reps named their Rep codes', await ap.getByRole('link', { name: /Reps named their Rep codes/ }).count() === 1)
      await ap.goto(HOST + '/admin/customer-reps', { waitUntil: 'load' }); await settle(ap)
      check('/admin/customer-reps shows both answers', await ap.getByText(`${login} says this is them`).count() === 2)
      await scan(ap, '/admin/customer-reps: answers waiting')
      await ap.getByRole('button', { name: `Decline ${login} for ${codeB}` }).click()
      await ap.getByText(`Declined ${login} for ${codeB}.`).waitFor({ timeout: 15000 }).catch(() => {}); await settle(ap, 1500)
      await ap.getByRole('button', { name: `Approve ${login} for ${codeA}` }).click()
      await ap.getByText(`QuickBooks rep ${codeA} is now ${coder.email}.`).waitFor({ timeout: 15000 }).catch(() => {}); await settle(ap, 1500)
      await ap.close()
    } else {
      console.log('  (office half skipped: set E2E_ADMIN_TOTP to the dev server\'s ADMIN_TOTP_SECRET to run it; approving directly)')
      await admin.from('qb_rep_map').insert({ initials: codeA, rep_email: coder.email, updated_by: 'e2e' })
      await admin.from('rep_code_answers').update({ decision: 'approved', decided_by: 'e2e' }).eq('code', codeA).eq('rep_email', coder.email)
      await admin.from('rep_code_answers').update({ decision: 'declined', decided_by: 'e2e' }).eq('code', codeB).eq('rep_email', coder.email)
    }
    const { data: mapped } = await admin.from('qb_rep_map').select('initials, rep_email').in('initials', [codeA, codeB])
    check('approved code is mapped to the rep, declined one is not', JSON.stringify(mapped) === JSON.stringify([{ initials: codeA, rep_email: coder.email }]), JSON.stringify(mapped))
    check('answers settled: approved and declined', JSON.stringify(await answers()) === JSON.stringify([{ code: codeA, answer: 'yes', decision: 'approved' }, { code: codeB, answer: 'yes', decision: 'declined' }]), JSON.stringify(await answers()))
    const again = await coder.call('POST', '/rep/api/code-answers', { code: codeB, answer: 'yes' })
    check("rep can't change a decided answer (409)", again.status === 409, `got ${again.status}`)

    // The approved code's customer is now the rep's: log a call to them.
    await page.goto(HOST + '/rep', { waitUntil: 'load' }); await settle(page)
    check('rep home: no more questions about the test codes', await page.getByRole('button', { name: new RegExp(`that's me: E2E[AB]${n}`) }).count() === 0)
    // Their balance (customer invoices phase 4): an unpaid invoice from 400
    // days ago (outside the 12-month window the later checks count).
    const old = (d) => new Date(Date.now() - d * 864e5).toISOString().slice(0, 10)
    const bal = await admin.from('qb_invoices').insert({ txn_id: `E2E-TXN-BAL-${stamp}`, customer_list_id: listId, customer_name: company, txn_date: old(400), subtotal_cents: 2500, pulled_at: now, ref_number: 'B-77', due_date: old(370), balance_cents: 2500, is_paid: false, terms: null, po_number: null })
    check('balance test invoice seeded', !bal.error, bal.error?.message)
    const paused = await invoicesPaused(page)
    await page.goto(HOST + `/rep/customers/${encodeURIComponent(listId)}`, { waitUntil: 'load' }); await settle(page)
    const balText = await page.locator('section[aria-labelledby="balance-h"]').innerText().catch(() => '')
    if (paused) check('rep customer page: no balance while invoices are switched off', balText === '', JSON.stringify(balText.slice(0, 120)))
    else check('rep customer page: what they owe and overdue', /Owes\s*\$25\.00/.test(balText) && balText.includes('overdue') && balText.includes('B-77') && /\d+ days late/.test(balText), JSON.stringify(balText.slice(0, 200)))
    await page.getByRole('button', { name: `Log a call to ${company}` }).click()
    await page.getByLabel('How did it go?').selectOption('will_order')
    await page.getByLabel('Note (optional)').fill('e2e: call back Friday')
    await page.getByRole('form', { name: `Log a call to ${company}` }).getByRole('button', { name: 'Save' }).click()
    await page.getByRole('list', { name: 'Calls to this customer' }).getByText('Will order', { exact: true }).waitFor({ timeout: 15000 }).catch(() => {})
    const callList = page.getByRole('list', { name: 'Calls to this customer' })
    check('call listed on the customer page, with its note', await callList.getByText('Will order', { exact: true }).count() === 1 && await callList.getByText('e2e: call back Friday').count() === 1)
    await scan(page, 'rep customer page: call logged')
    await page.goto(HOST + `/rep/customers?q=${encodeURIComponent(company)}`, { waitUntil: 'load' }); await settle(page, 4000)
    check('My customers shows the last call', /Last call .*Will order/.test(await page.locator('body').innerText()))

    if (adminCtx) {
      // An older call followed by an invoice: counted as a call that worked.
      // The invoice is 20 days old, well inside "last 30 days" (Pacific dates):
      // at exactly 30 days, a UTC date fell in or out of the window by time of day.
      const dayIso = (d) => new Date(Date.now() - d * 864e5).toISOString()
      const seed = await Promise.all([
        admin.from('customer_followups').insert({ qb_customer_list_id: listId, outcome: 'will_order', note: 'e2e', logged_by: coder.email, logged_at: dayIso(40) }),
        admin.from('qb_invoices').insert({ txn_id: txn, customer_list_id: listId, customer_name: company, txn_date: dayIso(20).slice(0, 10), subtotal_cents: 123400, pulled_at: now }),
      ])
      check('older call + invoice seeded', seed.every((r) => !r.error), seed.map((r) => r.error?.message).join(' '))
      const ap = await adminCtx.newPage()
      await ap.goto(HOST + '/admin/call-results', { waitUntil: 'load' }); await settle(ap)
      const row = await ap.locator('tr', { hasText: coder.email }).innerText().catch(() => '')
      check('Calls that worked: 2 calls, 1 ordered (100%), $1,234, 1 waiting', /\t2\t1\t1 \(100%\)\t\$1,234\t1$/.test(row), JSON.stringify(row))
      await scan(ap, '/admin/call-results')
      // Rep activity: this rep's one customer (bought 20 days ago, so not
      // quiet), today's call this week, the 40-day-old one outside 30 days.
      await ap.goto(HOST + '/admin/rep-activity', { waitUntil: 'load' }); await settle(ap)
      const actRow = await ap.locator('tr', { hasText: coder.email }).innerText().catch(() => '')
      check('Rep activity: 1 customer, bought, 30-day sales, not quiet, none due, 1 call this week (will order)', /\t1\t1\t\$[\d,]+\t0\t0\t(0|—)\t1\t1 ?\(1 will order\)\ttoday\t/.test(actRow), JSON.stringify(actRow))
      await scan(ap, '/admin/rep-activity')
      // Needs follow-up: the "close old requests" bar shows (never pressed
      // here: it would close real requests).
      await ap.goto(HOST + '/admin/orders?view=followup', { waitUntil: 'load' }); await settle(ap)
      const closeBtn = ap.getByRole('button', { name: /^Mark \d+ as Lost, no email$/ })
      check('Needs follow-up offers "close old requests" (not pressed)', await ap.getByLabel('Close requests waiting over').count() === 1 && await closeBtn.count() === 1, await closeBtn.innerText().catch(() => 'missing'))
      await scan(ap, '/admin/orders?view=followup')
      // Zero-result searches: codes searched that no catalog product has.
      await ap.goto(HOST + '/admin/zero-results', { waitUntil: 'load' }); await settle(ap)
      check('/admin/zero-results lists codes searched for but not in the catalog', await ap.getByRole('heading', { name: 'Searched for, but not in the catalog' }).count() === 1)
      await scan(ap, '/admin/zero-results')
      // Reorder report (read-only): the three groups and the download.
      await ap.goto(HOST + '/admin/reorder', { waitUntil: 'load' }); await settle(ap)
      check('/admin/reorder shows Reorder now / Watch / Count first', (await ap.getByRole('heading', { level: 2 }).allInnerTexts()).map((t) => t.replace(/\s*\(.*$/, '')).join('|') === 'Reorder now|Watch|Count first')
      const xlsx = await ap.request.get(HOST + '/admin/api/reorder/export')
      check('reorder download is an .xlsx', xlsx.ok() && /spreadsheetml/.test(xlsx.headers()['content-type'] ?? ''), String(xlsx.status()))
      await scan(ap, '/admin/reorder')
      // Purchase order: tick one product -> draft -> edit, save, sheet ->
      // Mark sent -> Cancel. Nothing leaves the app; cleanupUser deletes it.
      const pickBox = ap.locator('input[name="pick"]').first()
      if (await pickBox.count()) {
        await pickBox.check()
        await ap.getByRole('button', { name: 'Create draft order from ticked' }).click()
        await ap.waitForURL(/\/admin\/purchase-orders\/[0-9a-f-]{36}$/, { timeout: 30000 }).catch(() => {})
        await settle(ap)
        const poRef = (await ap.getByRole('heading', { level: 1 }).innerText().catch(() => '')).trim()
        check('draft order created from the reorder report', /^PO-\d{4}-\d{3,}$/.test(poRef) && await ap.getByText('Draft', { exact: true }).count() > 0, poRef)
        check('draft has the ticked product', await ap.locator('tbody tr').count() === 1)
        const poSku = (await ap.locator('tbody tr td span.font-mono').first().innerText().catch(() => '')).trim()
        await ap.getByLabel('Supplier').fill('E2E supplier')
        await ap.getByLabel('Expected on the shelf').fill('2099-03-01')
        await ap.getByLabel(/^Price per (case|piece) of /).first().fill('12.34')
        await ap.getByRole('button', { name: 'Save', exact: true }).click()
        await ap.getByText('Saved.').waitFor({ timeout: 15000 }).catch(() => {})
        check('draft saves', await ap.getByText('Saved.').count() === 1)
        await scan(ap, '/admin/purchase-orders/[id]: draft')
        const sheetRes = await ap.request.get(ap.url().replace('/admin/purchase-orders/', '/admin/api/purchase-orders/') + '/sheet')
        check('order sheet is an .xlsx named after the order', sheetRes.ok() && /spreadsheetml/.test(sheetRes.headers()['content-type'] ?? '') && (sheetRes.headers()['content-disposition'] ?? '').includes(`${poRef}.xlsx`), String(sheetRes.status()))
        ap.once('dialog', (d) => d.accept())
        await ap.getByRole('button', { name: 'Mark sent' }).click()
        await ap.getByText('Sent', { exact: true }).waitFor({ timeout: 15000 }).catch(() => {})
        check('Mark sent: status Sent, price kept, lines locked', await ap.getByText('Sent', { exact: true }).count() > 0 && await ap.getByText('12.34').count() === 1 && await ap.getByLabel(/^Price per (case|piece) of /).count() === 0)
        // Now on order: the reorder report counts it (shown with its due
        // date), or the product had enough with it to leave the list.
        const poUrl = ap.url()
        await ap.goto(HOST + '/admin/reorder', { waitUntil: 'load' }); await settle(ap)
        const skuRows = ap.locator('tbody tr', { has: ap.locator('span.font-mono', { hasText: new RegExp(`^${poSku.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) })
        const skuText = (await skuRows.count()) ? await skuRows.first().innerText() : ''
        check('reorder report counts the sent order (due date shown, or off the list)', poSku !== '' && (skuText === '' || skuText.includes('due Mar 1, 2099')), `${poSku}: ${JSON.stringify(skuText.slice(0, 200))}`)
        await ap.goto(poUrl, { waitUntil: 'load' }); await settle(ap)
        ap.once('dialog', (d) => d.accept())
        await ap.getByRole('button', { name: 'Cancel order' }).click()
        await ap.getByText('Cancelled', { exact: true }).waitFor({ timeout: 15000 }).catch(() => {})
        check('Cancel order: status Cancelled', await ap.getByText('Cancelled', { exact: true }).count() > 0)
        await ap.goto(HOST + '/admin/purchase-orders', { waitUntil: 'load' }); await settle(ap)
        check('/admin/purchase-orders lists it under Done', await ap.locator('section', { has: ap.getByRole('heading', { name: /^Done/ }) }).getByText(poRef).count() === 1)
        await scan(ap, '/admin/purchase-orders')

        // Containers fill orders (phase 4). A test order for a product on no
        // real open order, then two fake containers inserted as already
        // received (no Erply call; inserted applied, so the arrived_at
        // trigger, which fires on UPDATE, never runs). Deleted at the end.
        const { data: openPo } = await admin.from('purchase_orders').select('id').in('status', ['sent', 'partly_received'])
        const { data: busyLines } = (openPo ?? []).length ? await admin.from('purchase_order_lines').select('product_id').in('po_id', openPo.map((o) => o.id)) : { data: [] }
        const busy = new Set((busyLines ?? []).map((l) => l.product_id))
        const { data: cands } = await admin.from('products').select('id, sku, case_pieces').eq('is_active', true).gt('case_pieces', 1).order('id').limit(50)
        const prod = (cands ?? []).find((p) => !busy.has(p.id))
        if (prod) {
          const cp = prod.case_pieces
          const made = await ap.request.post(HOST + '/admin/api/purchase-orders', { data: { items: [{ productId: prod.id, cases: 2 }] } })
          const { id: poId, ref: ref2 } = made.ok() ? await made.json() : {}
          const sent = poId ? await ap.request.post(`${HOST}/admin/api/purchase-orders/${poId}`, { data: { action: 'send' } }) : null
          check('container test: order for 2 cases created and sent', !!sent?.ok(), `${made.status()} ${sent?.status()}`)
          const fakeContainer = async (tag, pieces) => {
            const now = new Date().toISOString()
            const { data: s, error } = await admin.from('shipments').insert({
              file_name: `E2E purchase order test ${tag}`, file_hash: `e2e-po-${stamp}-${tag}`, container_ref: `E2E-CONT-${tag}`,
              line_count: 1, status: 'applied', staged_by: 'e2e', applied_by: 'e2e', applied_at: now,
            }).select('id').single()
            if (error) throw error
            const { error: le } = await admin.from('shipment_lines').insert({ shipment_id: s.id, sku: prod.sku, qty_shipped: pieces, qty_received: pieces, match_status: 'matched', applied_at: now })
            if (le) throw le
          }
          const match = async () => {
            await ap.goto(HOST + '/admin/purchase-orders', { waitUntil: 'load' }); await settle(ap)
            await ap.getByRole('button', { name: 'Match received containers' }).click()
            const st = ap.getByRole('status').filter({ hasText: /Credited|Nothing new|Could not/ })
            await st.waitFor({ timeout: 30000 }).catch(() => {})
            return (await st.innerText().catch(() => '')).trim()
          }
          if (poId) {
            // Container A: one case of the two.
            await fakeContainer('A', cp)
            let msg = await match()
            check('container A credits one case to the order', msg === `Credited ${cp.toLocaleString('en-US')} pieces to ${ref2}.`, msg)
            msg = await match()
            check('matching again adds nothing', msg.startsWith('Nothing new'), msg)
            await ap.goto(`${HOST}/admin/purchase-orders/${poId}`, { waitUntil: 'load' }); await settle(ap)
            check('order is Partly received, line shows container A', await ap.locator('span.rounded-full', { hasText: /^Partly received$/ }).count() === 1 && await ap.getByText(new RegExp(`Received ${cp.toLocaleString('en-US')} from E2E-CONT-A on `)).count() === 1)
            await scan(ap, '/admin/purchase-orders/[id]: partly received')
            // Container B: more than the rest; only the rest is credited.
            await fakeContainer('B', cp + 5)
            msg = await match()
            check('container B credits only what was left (not the 5 extra)', msg === `Credited ${cp.toLocaleString('en-US')} pieces to ${ref2}.`, msg)
            check('lead time is measured once containers arrive', await ap.getByText(/days measured/).count() === 1)
            await ap.goto(`${HOST}/admin/purchase-orders/${poId}`, { waitUntil: 'load' }); await settle(ap)
            const { data: line } = await admin.from('purchase_order_lines').select('pieces, received_pieces').eq('po_id', poId).single()
            check('order is Received, both containers listed, 2 cases in', await ap.locator('span.rounded-full', { hasText: /^Received$/ }).count() === 1 && await ap.getByText(/from E2E-CONT-[AB] on /).count() === 2 && line?.received_pieces === 2 * cp && line?.pieces === 2 * cp, JSON.stringify(line))
            check('a received order can no longer be cancelled', await ap.getByRole('button', { name: 'Cancel order' }).count() === 0)
            // The database refuses over-crediting (0125 po_receipt_guard): one
            // more receipt for this fully received line must fail.
            const { data: poLine } = await admin.from('purchase_order_lines').select('id').eq('po_id', poId).single()
            const { data: shipA } = await admin.from('shipments').select('id').eq('file_hash', `e2e-po-${stamp}-A`).single()
            const { data: slA } = shipA ? await admin.from('shipment_lines').select('id').eq('shipment_id', shipA.id).single() : { data: null }
            const { error: overErr } = poLine && slA
              ? await admin.from('purchase_order_receipts').insert({ po_line_id: poLine.id, shipment_id: shipA.id, shipment_line_id: slA.id, pieces: 1, received_at: new Date().toISOString() })
              : { error: { message: 'setup failed' } }
            check('the database refuses a receipt past what was ordered or received (0125)', /po_receipt_guard/.test(overErr?.message ?? ''), overErr?.message ?? 'insert was allowed')
          }
          await admin.from('shipments').delete().like('file_hash', `e2e-po-${stamp}-%`) // lines and receipts cascade
        } else {
          console.log('  SKIP  container test: no product free of real open orders')
        }
      } else {
        console.log('  SKIP  purchase order flow: nothing to tick on /admin/reorder')
      }

      // Count plan: Start a session (the plan's last shown one), it can't be
      // started twice, it shows as in progress, then cancel it. Starting reads
      // Erply stock only; nothing is applied. cleanupUser deletes the count.
      await ap.goto(HOST + '/admin/count/plan', { waitUntil: 'load' }); await settle(ap)
      check('/admin/count/plan shows coverage and sessions', await ap.getByText('of sales value on known stock now').count() === 1 && await ap.getByRole('heading', { name: 'Sessions, best first' }).count() === 1)
      await scan(ap, '/admin/count/plan')
      const planX = await ap.request.get(HOST + '/admin/api/count/plan-export')
      check('count plan download is an .xlsx (link on the page)', await ap.getByRole('link', { name: 'Download plan (.xlsx)' }).count() === 1 && planX.ok() && /spreadsheetml/.test(planX.headers()['content-type'] ?? '') && /count-plan-\d{4}-\d{2}-\d{2}\.xlsx/.test(planX.headers()['content-disposition'] ?? ''), String(planX.status()))
      const startBtns = ap.getByRole('button', { name: /^Start / })
      if (await startBtns.count()) {
        const sessionLabel = (await startBtns.last().innerText()).replace(/^Start\s*/, '').trim()
        await startBtns.last().click()
        await ap.waitForURL(/\/admin\/count\/[0-9a-f-]{36}$/, { timeout: 60000 }).catch(() => {})
        const countId = ap.url().match(/\/admin\/count\/([0-9a-f-]{36})$/)?.[1]
        const { data: cl } = countId ? await admin.from('stock_count_lines').select('product_id').eq('count_id', countId) : { data: [] }
        check('Start opens a count with the session\'s products', !!countId && (cl ?? []).length > 0 && await ap.getByText(sessionLabel).count() > 0, `${sessionLabel} ${countId} ${(cl ?? []).length}`)
        const dup = await ap.request.post(HOST + '/admin/api/stock-count', { data: { productIds: (cl ?? []).map((l) => l.product_id), label: 'E2E duplicate' } })
        check('the same products can\'t be started twice', dup.status() === 400 && /already on the open count/.test((await dup.json().catch(() => ({}))).error ?? ''), String(dup.status()))
        await ap.goto(HOST + '/admin/count/plan', { waitUntil: 'load' }); await settle(ap)
        check('plan lists it under In progress', await ap.locator('section', { has: ap.getByRole('heading', { name: 'In progress' }) }).getByText(sessionLabel).count() === 1)
        const cancel = countId ? await ap.request.post(`${HOST}/admin/api/stock-count/${countId}`, { data: { action: 'cancel' } }) : null
        check('the test count cancels', !!cancel?.ok(), String(cancel?.status()))
        await ap.goto(HOST + '/admin/count', { waitUntil: 'load' }); await settle(ap)
        check('/admin/count "Count next" comes from the plan', await ap.getByRole('link', { name: 'See the full plan' }).count() === 1)
        await scan(ap, '/admin/count')
      } else {
        console.log('  SKIP  count plan Start: no sessions')
      }
      await adminCtx.close()
    }
    check('no page errors (rep codes and calls)', errors.length === 0, errors.join(' | '))
    await ctx.close()
  }

  // ── Rep pages on a phone ───────────────────────────────────────────────
  // Reps work from their phones: each rep page on a small iPhone and a
  // Pixel, with a test customer (a test-only Rep code mapped to this rep) and
  // an unanswered test code so the "Which QuickBooks Rep code is yours?"
  // question shows. Checks: nothing wider than the screen (no sideways
  // scrolling), tap targets at least 24 px (WCAG 2.2 target-size), and axe.
  // E2E_SHOTS=<folder> saves a full-page screenshot of each for a look.
  section('Rep pages on a phone')
  {
    const phoneRep = await signIn('browser-phone', { role: 'rep' })
    const personName = phoneRep.email.split('@')[0].replace(/[^a-z]/g, '')
    const n = String(stamp).slice(-5)
    const mappedCode = `E2EM${n}`, askCode = `E2EQ${n}`, listId = `E2E-P${stamp}`, company = `E2E Phone Wholesale Supply Co ${n}`
    const now = new Date().toISOString()
    const ins = await Promise.all([
      admin.from('qb_sales_reps').insert({ initial: askCode, name: personName, is_active: true, qb_list_id: null, pulled_at: now }),
      admin.from('qb_customer_directory').insert([
        { qb_customer_list_id: listId, full_name: company, company_name: company, email: `${PREFIX}phonecust-${stamp}@example.com`, phone: null, sales_rep: mappedCode, pulled_at: now },
        { qb_customer_list_id: `${listId}-Q`, full_name: `${company} Q`, company_name: `${company} Q`, email: null, phone: null, sales_rep: askCode, pulled_at: now },
      ]),
      admin.from('qb_rep_map').insert({ initials: mappedCode, rep_email: phoneRep.email, updated_by: 'e2e' }),
      admin.from('customer_followups').insert({ qb_customer_list_id: listId, outcome: 'left_message', note: 'e2e: a longer note to see how it wraps on a narrow phone screen', logged_by: phoneRep.email, logged_at: now }),
    ])
    check('test customer, Rep codes and a call created', ins.every((r) => !r.error), ins.map((r) => r.error?.message).join(' '))
    const pages = [
      ['/rep', 'rep home'],
      ['/rep/customers', 'My customers'],
      [`/rep/customers/${encodeURIComponent(listId)}`, 'customer page'],
      ['/rep/quotes', 'My quotes'],
      ['/saved-orders', 'saved orders'],
    ]
    for (const [deviceName, device] of PHONES) {
      const ctx = await browser.newContext(device)
      await ctx.addCookies(phoneRep.cookies)
      const page = await ctx.newPage()
      const errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      for (const [path, label] of pages) {
        await page.goto(HOST + path, { waitUntil: 'load' }); await settle(page)
        if (label === 'customer page') {
          // Open the forms a rep uses on a call.
          await page.getByRole('button', { name: `Log a call to ${company}` }).click().catch(() => {})
          await settle(page, 500)
        }
        await phoneChecks(page, deviceName, label)
      }
      check(`${deviceName}: no page errors`, errors.length === 0, errors.join(' | '))
      await ctx.close()
    }
  }

  // ── Customer pages on a phone ──────────────────────────────────────────
  // What a buyer uses on a phone, signed out and signed in, with the same
  // checks as the rep pages. The cart has an item (and, signed in, the
  // checkout form). The order status page has its own section below.
  section('Customer pages on a phone')
  {
    const { caseP } = await unitProducts()
    const { data: cats } = await admin.from('categories').select('slug').not('slug', 'is', null).order('display_order').limit(1)
    const phoneCust = await signIn('browser-phonecust')
    const guestPages = [
      ['/', 'home'],
      [`/?category=${encodeURIComponent(cats?.[0]?.slug ?? '')}`, 'a category'],
      ['/?q=bow', 'search results'],
      [`/product/${encodeURIComponent(caseP?.id ?? '')}`, 'product page'],
      ['/best-sellers', 'best sellers'],
      ['/new-arrivals', 'new arrivals'],
      ['/quick-order', 'quick order'],
      ['/login', 'login'],
      ['/register', 'register'],
      ['/credit-application', 'net-terms application'],
    ]
    const signedInPages = [
      ['/account', 'account'],
      ['/account/settings', 'account settings'],
      ['/account/order-guide', 'order guide'],
      ['/my-orders', 'my orders'],
      ['/favorites', 'favorites'],
      ['/saved-orders', 'saved orders (customer)'],
    ]
    for (const [deviceName, device] of PHONES) {
      for (const [who, cookies, pages] of [['guest', null, guestPages], ['customer', phoneCust.cookies, signedInPages]]) {
        const ctx = await browser.newContext(device)
        if (cookies) await ctx.addCookies(cookies)
        const page = await ctx.newPage()
        const errors = []
        page.on('pageerror', (e) => errors.push(e.message))
        for (const [path, label] of pages) {
          await page.goto(HOST + path, { waitUntil: 'load' }); await settle(page)
          if (label === 'home') check(`${deviceName}: homepage banner shows`, await page.getByRole('heading', { name: 'Everything for your shelves, from one catalog' }).count() === 1)
          if (label === 'search results') check(`${deviceName}: no banner on a search`, await page.getByRole('heading', { name: 'Everything for your shelves, from one catalog' }).count() === 0)
          if (label === 'home') check(`${deviceName}: search hint fits ("Search...")`, await page.getByRole('searchbox', { name: 'Search products by name or SKU' }).getAttribute('placeholder').catch(() => null) === 'Search...')
          await phoneChecks(page, deviceName, label)
        }
        await addFirstProductToCart(page)
        await phoneChecks(page, deviceName, `cart with an item (${who})`)
        check(`${deviceName}: no page errors (${who})`, errors.length === 0, errors.join(' | '))
        await ctx.close()
      }
    }
  }

  // ── Order status page on a phone ───────────────────────────────────────
  // A test order written straight to the database (nothing is submitted, so
  // no email), already closed and dismissed so it never shows in the office's
  // queues, opened through its private link (?t=) the way a customer does.
  section('Order status page on a phone')
  {
    const { caseP, pcP } = await unitProducts()
    const ref = `E2E-ORD-${stamp}`, token = crypto.randomUUID().replace(/-/g, '')
    const { data: order, error } = await admin.from('order_requests').insert({
      reference_code: ref, access_token: token, status: 'contacted', dismissed_at: new Date().toISOString(), dismissed_reason: 'test', dismissed_by: 'e2e', entered_in_qb: true,
      customer_name: 'E2E Phone Buyer', customer_email: `${PREFIX}orderphone-${stamp}@example.com`, customer_company: 'E2E Phone Wholesale Supply Co',
      customer_phone: '559-010-0160', po_number: 'E2E-PO-1', notes: 'e2e: a note long enough to wrap across a narrow phone screen',
      ship_address1: '12 Main St', ship_city: 'Austin', ship_state: 'TX', ship_zip: '78701', subtotal_cents: 0,
    }).select('id').single()
    check('test order created', !error && !!order, error?.message)
    if (order) {
      const items = [caseP, pcP].filter(Boolean).map((p, i) => ({ order_id: order.id, product_id: p.id, sku: p.sku, name: p.name, unit_price_cents: 1234, qty: i ? 3 : 240, line_total_cents: 1234 * (i ? 3 : 240) }))
      const ins = await admin.from('order_items').insert(items)
      check('test order items created', !ins.error, ins.error?.message)
      for (const [deviceName, device] of PHONES) {
        const ctx = await browser.newContext(device)
        const page = await ctx.newPage()
        const errors = []
        page.on('pageerror', (e) => errors.push(e.message))
        await page.goto(HOST + `/order/${encodeURIComponent(ref)}?t=${token}`, { waitUntil: 'load' }); await settle(page)
        const body = await page.locator('body').innerText()
        check(`${deviceName}: order page opens with its reference and items`, body.includes(ref) && items.every((it) => body.includes(it.name)), body.slice(0, 160))
        await phoneChecks(page, deviceName, 'order status')
        check(`${deviceName}: no page errors (order status)`, errors.length === 0, errors.join(' | '))
        await ctx.close()
      }
      const anon = await fetch(HOST + `/order/${encodeURIComponent(ref)}`, { redirect: 'manual' })
      check('without the link the order stays private', !(await anon.text()).includes('E2E Phone Buyer'))
    }
  }

  // ── Case break + Wholesale on big orders (CASE_BREAK_PRICING,
  // ORDER_WHOLESALE_PRICING on the dev server) ─────────────────────────────
  // Tiered buyers only (lib/order-rules.ts *_TIERED_ONLY): a full case at the
  // case price, extras at the piece price; $300+ puts a tier priced above
  // Wholesale (Exclusive) at Wholesale. Retail buyers get neither. Skipped
  // when the server has the case break off (reprice lists no caseBreaks).
  // /account/invoices (docs/CUSTOMER-INVOICES-PLAN.md): a test QuickBooks
  // customer (E2E-…, swept by cleanupQuickBooksRows) tied to a confirmed test
  // login by its unique email. Totals, overdue, detail with lines, statement
  // aging; another customer's invoice by URL is not found; an unmatched login
  // sees a message and no data.
  section('Customer invoices')
  {
    const buyer = await signIn('browser-invoices')
    const listId = `E2E-INV-${stamp}`, other = `E2E-INV-OTHER-${stamp}`
    const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10)
    const inv = (txn, o) => ({ txn_id: `E2E-TXN-${txn}-${stamp}`, customer_list_id: listId, customer_name: 'E2E Invoice Co', txn_date: day(-40), subtotal_cents: 10000, pulled_at: new Date().toISOString(), ref_number: txn, due_date: day(-10), balance_cents: 10000, is_paid: false, terms: 'Net 30', po_number: null, ...o })
    const seeded = await Promise.all([
      admin.from('qb_customer_directory').insert([
        { qb_customer_list_id: listId, full_name: 'E2E Invoice Co', company_name: 'E2E Invoice Co', email: buyer.email, phone: null, sales_rep: null, pulled_at: new Date().toISOString() },
        { qb_customer_list_id: other, full_name: 'E2E Other Co', company_name: 'E2E Other Co', email: null, phone: null, sales_rep: null, pulled_at: new Date().toISOString() },
      ]),
      admin.from('qb_invoices').insert([
        inv('9001', { po_number: 'PO-77', balance_cents: 4000 }),                         // 10 days late, $40 owed
        inv('9002', { txn_date: day(-5), due_date: day(25), subtotal_cents: 6000, balance_cents: 6000 }), // not due yet
        inv('9003', { is_paid: true, balance_cents: 0 }),                                   // paid
        { ...inv('9999', {}), customer_list_id: other, customer_name: 'E2E Other Co' },      // someone else's
      ]),
      admin.from('qb_invoice_lines').insert([{ txn_id: `E2E-TXN-9001-${stamp}`, line_no: 1, customer_list_id: listId, txn_date: day(-40), item_full_name: 'Toys:E2E-SKU', sku: 'E2E-SKU', qty: 24, amount_cents: 10000, pulled_at: new Date().toISOString() }]),
    ])
    check('invoice test data seeded', seeded.every((r) => !r.error), seeded.map((r) => r.error?.message).join(' '))
    const ctx = await browser.newContext(desktop)
    await ctx.addCookies(buyer.cookies)
    const page = await ctx.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    if (await invoicesPaused(page)) {
      // Switched off: a matched customer with real open invoices still sees no data.
      const off = await page.locator('main').innerText()
      check('invoices switched off: a "call the office" note, no totals or invoice numbers', off.includes(INVOICES_PAUSED_TEXT) && !off.includes('Total owed') && !off.includes('9001'), off.slice(0, 200))
      const detailOff = await page.goto(`${HOST}/account/invoices/E2E-TXN-9001-${stamp}`, { waitUntil: 'load' })
      check('invoices switched off: an invoice by URL shows no data', !(await page.locator('body').innerText()).includes('PO-77'), `status ${detailOff.status()}`)
      console.log('  SKIP  the rest of Customer invoices: switched off (INVOICES_ENABLED)')
      await ctx.close()
    } else {
    await page.goto(HOST + '/account/invoices', { waitUntil: 'load' }); await settle(page)
    const text = await page.locator('main').innerText()
    check('totals: $100.00 owed, $40.00 overdue (1), 2 open', /\$100\.00\s*\nTotal owed/.test(text) && /\$40\.00\s*\nOverdue \(1\)/.test(text) && /2\s*\nOpen invoices/.test(text), text.slice(0, 300))
    // Section titles render uppercase (CSS); days late depends on the time zone (9 or 10).
    check('overdue badge and paid history', /(?:^|\s)(9|10) days late/.test(text) && /paid \(last 12 months\)[\s\S]*9003/i.test(text), text.slice(0, 600))
    await scan(page, '/account/invoices')
    await page.getByRole('link', { name: '9001' }).click(); await page.waitForURL(/\/account\/invoices\/E2E-TXN-9001/); await settle(page, 1500)
    const detail = await page.locator('main').innerText()
    check('invoice detail: number, PO, terms, the line, still owed', detail.includes('9001') && detail.includes('PO-77') && detail.includes('Net 30') && detail.includes('E2E-SKU') && /Still owed\s*\$40\.00/.test(detail), detail.slice(0, 300))
    await page.goto(HOST + '/account/invoices/statement', { waitUntil: 'load' }); await settle(page, 1500)
    const st = await page.locator('main').innerText()
    check('statement: aging (current $60, 1-30 days $40) and total $100', /Current\s*\$60\.00/.test(st) && /1–30 days\s*\$40\.00/.test(st) && /Total owed\s*\$100\.00/.test(st), st.slice(0, 300))
    await scan(page, '/account/invoices/statement')
    const theirs = await page.goto(`${HOST}/account/invoices/E2E-TXN-9999-${stamp}`, { waitUntil: 'load' })
    check("another customer's invoice by URL: not found", theirs.status() === 404 && !(await page.locator('body').innerText()).includes('9999'), `status ${theirs.status()}`)
    check('no page errors (invoices)', errors.length === 0, errors.join(' | '))
    await ctx.close()
    // A login with no QuickBooks customer: a message, no data.
    const stranger = await signIn('browser-noinvoices')
    const sctx = await browser.newContext(desktop)
    await sctx.addCookies(stranger.cookies)
    const sp = await sctx.newPage()
    await sp.goto(HOST + '/account/invoices', { waitUntil: 'load' }); await settle(sp, 1500)
    const stext = await sp.locator('main').innerText()
    check("unmatched login: \"couldn't match\" message, no totals", stext.includes("couldn't match your login") && !stext.includes('Total owed'), stext.slice(0, 200))
    await sctx.close()
    }
  }

  section('Case break')
  {
    const money = (c) => `$${(c / 100).toFixed(2)}`
    const buyer = await signIn('browser-casebreak', { role: 'rep' })
    const ask = (tier, items) => fetch(HOST + '/api/cart/reprice', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: [...buyer.cookies.map((c) => `${c.name}=${c.value}`), ...(tier ? [`rep_tier=${tier}`] : [])].join('; ') },
      body: JSON.stringify({ items }),
    }).then((r) => r.json())
    // A browser signed in as the rep with `tier` picked, cart seeded with one line.
    const cartPage = async (tier, line, key) => {
      const ctx = await browser.newContext(desktop)
      await ctx.addCookies([...buyer.cookies, ...(tier ? [{ name: 'rep_tier', value: tier, url: HOST }] : [])])
      await ctx.addInitScript(([c, k]) => { if (!sessionStorage.getItem(k)) { localStorage.setItem('livecatalog_cart_v1', c); sessionStorage.setItem(k, '1') } }, [JSON.stringify([{ unit: 'pc', unitSize: 1, imageUrl: null, ...line }]), key])
      const page = await ctx.newPage()
      const errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      return { ctx, page, errors }
    }
    const { data: cands } = await admin
      .from('products')
      .select('id, sku, name, price_cents, case_price_cents, stock_qty')
      .eq('is_active', true).eq('manually_hidden', false)
      .not('case_price_cents', 'is', null).gt('stock_qty', 60)
      .ilike('name', '%1/pk %bx/cs%')
      .limit(40)
    let pick = null
    for (const p of cands ?? []) {
      const size = Number(p.name.match(/\b1\/pk (\d+)bx\/cs/i)?.[1])
      if (!(size > 1 && size <= 50)) continue
      const r = await ask('wholesale', [{ productId: p.id, qty: size - 1 }])
      if (r?.caseBreaks?.[p.id]) { pick = { ...p, size, cb: r.caseBreaks[p.id], wPiece: r.prices[p.id] }; break }
    }
    if (!pick) {
      console.log('  SKIP  no case break offered (server switch off, or no product fits)')
    } else {
      const { size, cb, wPiece } = pick
      const line = (qty, priceCents) => ({ productId: pick.id, sku: pick.sku, name: pick.name, priceCents, qty })
      check(`reprice reports a case of ${size} for ${pick.sku}`, cb.caseSize === size && cb.caseCents === pick.case_price_cents, JSON.stringify(cb))
      check(`Wholesale piece price is case x1.2 (${money(wPiece)})`, wPiece === Math.ceil((pick.case_price_cents * 1.2) / 5 - 1e-6) * 5)

      // Signed out: no prices, so no case price either.
      const guest = await fetch(HOST + '/api/cart/reprice', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items: [{ productId: pick.id, qty: size }] }) }).then((r) => r.json())
      check('signed out: the case price stays hidden', guest.pricesHidden === true && !guest.caseBreaks?.[pick.id], JSON.stringify(guest).slice(0, 200))

      // Retail (a rep with no tier picked, or the Retail tier): neither rule.
      for (const [label, tier] of [['no tier', null], ['Retail tier', 'retail']]) {
        const r = await ask(tier, [{ productId: pick.id, qty: 30 * size }])
        check(`retail (${label}): no case price, no $300 rule`, r.prices?.[pick.id] === pick.price_cents && !r.caseBreaks?.[pick.id] && !r.orderWholesale, JSON.stringify({ p: r.prices, c: r.caseBreaks, o: r.orderWholesale }))
      }
      {
        const { ctx, page, errors } = await cartPage(null, line(size, pick.price_cents), 'rt-seeded')
        await page.goto(HOST + `/product/${pick.id}`, { waitUntil: 'load' }); await settle(page, 3000)
        check('retail: product page has no full-case price', await page.getByText('Buy a full case of').count() === 0)
        await page.goto(HOST + `/?q=${encodeURIComponent(pick.sku)}`, { waitUntil: 'load' }); await settle(page, 3000)
        check('retail: search result card has no case line', await page.getByText(/^Case of \d+:/).count() === 0)
        await page.goto(HOST + '/cart', { waitUntil: 'load' }); await settle(page, 3000)
        check(`retail, 1 case: all at retail (${money(size * pick.price_cents)})`, await page.getByText(money(size * pick.price_cents), { exact: true }).count() >= 1 && await page.getByText('at the case price').count() === 0, (await page.locator('main').innerText()).slice(0, 300))
        check('no page errors (retail)', errors.length === 0, errors.join(' | '))
        await ctx.close()
      }

      // Wholesale tier: 11 -> 12 -> 14 -> 24.
      {
        const { ctx, page, errors } = await cartPage('wholesale', line(size - 1, wPiece), 'cb-seeded')
        await page.goto(HOST + `/product/${pick.id}`, { waitUntil: 'load' }); await settle(page, 3000)
        check('Wholesale: product page shows the full-case price', await page.getByText(`Buy a full case of ${size}:`).count() === 1)
        await page.goto(HOST + `/?q=${encodeURIComponent(pick.sku)}`, { waitUntil: 'load' }); await settle(page, 3000)
        check(`Wholesale: search result card shows "Case of ${size}: ${money(cb.caseCents)}/pc"`, await page.getByText(`Case of ${size}: ${money(cb.caseCents)}/pc`).count() >= 1, (await page.locator('main').innerText()).slice(0, 300))
        await scan(page, 'search results with a case price on the card')
        await page.goto(HOST + '/cart', { waitUntil: 'load' }); await settle(page, 3000)
        check('under a case: "Add 1 more for the case price"', await page.getByText('Add 1 more for the case price').count() === 1)
        check('under a case: the line is piece price x qty', await page.getByText(money(wPiece * (size - 1)), { exact: true }).count() >= 1)
        await page.getByRole('button', { name: `Increase quantity of ${pick.sku}` }).click(); await settle(page, 2500)
        check('a full case: priced at the case price', await page.getByText(money(cb.caseCents * size), { exact: true }).count() >= 1, (await page.locator('main').innerText()).slice(0, 300))
        check('a full case: says so', await page.getByText('1 case at the case price').count() === 1)
        for (let i = 0; i < 2; i++) { await page.getByRole('button', { name: `Increase quantity of ${pick.sku}` }).click(); await settle(page, 600) }
        await settle(page, 2000)
        check('1 case + 2 extras: extras at the piece price', await page.getByText(money(cb.caseCents * size + 2 * wPiece), { exact: true }).count() >= 1)
        for (let i = 0; i < size - 2; i++) { await page.getByRole('button', { name: `Increase quantity of ${pick.sku}` }).click(); await settle(page, 300) }
        await settle(page, 2500)
        check('2 cases: both at the case price', await page.getByText(money(2 * size * cb.caseCents), { exact: true }).count() >= 1 && await page.getByText('2 cases at the case price').count() === 1)
        check('Wholesale: no "add more for wholesale" nudge', await page.getByText('to get wholesale pricing on everything').count() === 0)
        await scan(page, 'cart with a case break')
        // The printed rep line card: "Case of 12" under a Wholesale price, not under catalog prices.
        await page.goto(HOST + `/rep/line-card?skus=${encodeURIComponent(pick.sku)}&price=tier:wholesale`, { waitUntil: 'load' }); await settle(page, 2000)
        check(`line card (Wholesale): "Case of ${size}: ${money(cb.caseCents)}/pc"`, await page.getByText(`Case of ${size}: ${money(cb.caseCents)}/pc`).count() === 1, (await page.locator('main').innerText()).slice(0, 300))
        await page.goto(HOST + `/rep/line-card?skus=${encodeURIComponent(pick.sku)}`, { waitUntil: 'load' }); await settle(page, 2000)
        check('line card (catalog prices): no case line', await page.getByText(/Case of \d+:/).count() === 0)
        check('no page errors (case break)', errors.length === 0, errors.join(' | '))
        await ctx.close()
      }

      // Exclusive tier and the $300 rule: under it, how far to go; over it,
      // the extras at Wholesale, full cases still at the case price.
      const x = await ask('exclusive', [{ productId: pick.id, qty: size - 1 }])
      const ow = x?.orderWholesale
      if (!ow) {
        console.log('  SKIP  Wholesale on big orders (server switch off)')
      } else {
        const xPiece = x.prices[pick.id]
        check(`Exclusive: $300 rule offers Wholesale (${money(xPiece)} -> ${money(ow.prices[pick.id] ?? 0)})`, ow.prices[pick.id] === wPiece && xPiece > wPiece, JSON.stringify(ow))
        let cases = 0
        while (cases * size * cb.caseCents + (size - 1) * xPiece < ow.minCents) cases++
        const { ctx, page, errors } = await cartPage('exclusive', line(size - 1, xPiece), 'ow-seeded')
        await page.goto(HOST + '/cart', { waitUntil: 'load' }); await settle(page, 3000)
        check(`$300 rule: under it, "Add ${money(ow.minCents - (size - 1) * xPiece)} more"`, await page.getByText(`Add ${money(ow.minCents - (size - 1) * xPiece)} more to get wholesale pricing on everything.`).count() === 1)
        await page.evaluate((c) => localStorage.setItem('livecatalog_cart_v1', c), JSON.stringify([{ unit: 'pc', unitSize: 1, imageUrl: null, ...line(cases * size + size - 1, xPiece) }]))
        await page.reload({ waitUntil: 'load' }); await settle(page, 3500)
        const expected = cases * size * cb.caseCents + (size - 1) * wPiece
        const saved = (size - 1) * (xPiece - wPiece)
        check(`$300 rule: ${cases} cases + ${size - 1} → extras at Wholesale (${money(expected)})`, await page.getByText(money(expected), { exact: true }).count() >= 2, (await page.locator('main').innerText()).slice(0, 400))
        check('$300 rule: says so, with the saving', await page.getByText(`You save ${money(saved)}.`).count() === 1)
        // In the cart lines: the rep header's tier switcher has a Wholesale option too.
        const marks = await page.locator('main li').getByText('Wholesale', { exact: true }).count()
        check('$300 rule: the line is marked Wholesale', marks === 1, `found ${marks}`)
        await scan(page, 'cart with Wholesale on a big order')
        check('no page errors ($300 rule)', errors.length === 0, errors.join(' | '))
        await ctx.close()

        // Rep quote links price the same as the cart; a retail quote gets neither.
        const quote = async (tierCode, qty) => {
          const so = await buyer.call('POST', '/api/saved-orders', { label: 'E2E case break quote', contact: {}, tierCode, items: [{ product_id: pick.id, qty }] })
          const sh = so.json?.id ? await buyer.call('POST', `/api/saved-orders/${so.json.id}/share`, { action: 'share' }) : null
          return sh?.json?.url ? await fetch(HOST + sh.json.url).then((r) => r.text()) : ''
        }
        const qty = cases * size + size - 1
        const xq = await quote('exclusive', qty)
        check(`quote, Exclusive: matches the cart (${money(expected)})`, xq.includes(money(expected)), xq.replace(/<[^>]*>/g, ' ').slice(0, 200))
        const rq = await quote(null, qty)
        check(`quote, no tier: all at retail (${money(qty * pick.price_cents)})`, rq.includes(money(qty * pick.price_cents)), rq.replace(/<[^>]*>/g, ' ').slice(0, 200))
      }

      // A real customer with the Wholesale tier (customers row): full cases
      // at the case price; the $300 rule adds nothing (already Wholesale).
      const tc = await signIn('browser-cbcust')
      const ins = await admin.from('customers').insert({ email: tc.email, name: 'E2E Case Break', discount_percent: 0, price_tier_code: 'wholesale' })
      check('tiered customer: profile created', !ins.error, ins.error?.message)
      const tr = await tc.call('POST', '/api/cart/reprice', { items: [{ productId: pick.id, qty: 2 * size + 3 }] })
      check('tiered customer: sees the Wholesale piece price', tr.json?.prices?.[pick.id] === wPiece, JSON.stringify(tr.json?.prices))
      check('tiered customer: case break offered', tr.json?.caseBreaks?.[pick.id]?.caseSize === size, JSON.stringify(tr.json?.caseBreaks))
      check('tiered customer: no extra Wholesale price from the $300 rule', !tr.json?.orderWholesale || !(pick.id in tr.json.orderWholesale.prices), JSON.stringify(tr.json?.orderWholesale))
      const tctx = await browser.newContext(desktop)
      await tctx.addCookies(tc.cookies)
      await tctx.addInitScript((c) => { if (!sessionStorage.getItem('tc-seeded')) { localStorage.setItem('livecatalog_cart_v1', c); sessionStorage.setItem('tc-seeded', '1') } }, JSON.stringify([{ unit: 'pc', unitSize: 1, imageUrl: null, ...line(2 * size + 3, wPiece) }]))
      const tpage = await tctx.newPage()
      const terrors = []
      tpage.on('pageerror', (e) => terrors.push(e.message))
      await tpage.goto(HOST + '/cart', { waitUntil: 'load' }); await settle(tpage, 3500)
      const tWant = 2 * size * cb.caseCents + 3 * wPiece
      check(`tiered customer, 2 cases + 3: ${money(tWant)}`, await tpage.getByText(money(tWant), { exact: true }).count() >= 2, (await tpage.locator('main').innerText()).slice(0, 300))
      check('tiered customer: no "add more for wholesale" nudge', await tpage.getByText('to get wholesale pricing on everything').count() === 0)
      check('no page errors (tiered customer)', terrors.length === 0, terrors.join(' | '))
      await tctx.close()
    }
  }

  // /admin/quickbooks-changes "Skip selected" on the real rows. The skip
  // calls are intercepted and answered ok, so no row is written: this checks
  // the ticking, the select-all, what is sent (one skip per ticked row, with
  // the note) and that a tab switch clears the selection.
  section('QuickBooks changes: Skip selected')
  if (!process.env.E2E_ADMIN_TOTP) {
    console.log('  (skipped: set E2E_ADMIN_TOTP to the dev server\'s ADMIN_TOTP_SECRET to run it)')
  } else {
    const boss = await signIn('browser-qbchanges', { role: 'admin' })
    const exp = Math.floor(Date.now() / 1000) + 3600
    const sig = createHmac('sha256', process.env.E2E_ADMIN_TOTP).update(`lyusa-2fa-v1|admin|${boss.id}|${exp}`).digest('base64url')
    const ctx = await browser.newContext(desktop)
    await ctx.addCookies([...boss.cookies, { name: 'lc_admin_2fa', value: `${exp}.${sig}`, url: HOST }])
    const page = await ctx.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    const sent = []
    await page.route('**/admin/api/quickbooks-changes', async (route) => {
      sent.push(route.request().postDataJSON())
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' })
    })
    page.on('dialog', (d) => d.accept(d.type() === 'prompt' ? 'e2e note' : undefined))
    await page.goto(HOST + '/admin/quickbooks-changes', { waitUntil: 'load' }); await settle(page)
    const { count: pending } = await admin.from('qb_change_review_items').select('id', { count: 'exact', head: true }).eq('status', 'pending')
    const rowBoxes = page.locator('tbody input[type="checkbox"]')
    const skipBtn = page.getByRole('button', { name: /^Skip selected \(\d+\)$/ })
    check(`one box per pending row (${pending})`, await rowBoxes.count() === pending, `boxes ${await rowBoxes.count()}`)
    check('Skip selected shown, disabled with nothing ticked', await skipBtn.innerText() === 'Skip selected (0)' && await skipBtn.isDisabled())
    if (pending >= 3) {
      await rowBoxes.nth(0).check(); await rowBoxes.nth(2).check()
      check('two ticked: Skip selected (2)', await skipBtn.innerText() === 'Skip selected (2)')
      const all = page.getByRole('checkbox', { name: 'Select all rows shown' })
      await all.check()
      check(`select all: Skip selected (${pending})`, await skipBtn.innerText() === `Skip selected (${pending})`)
      await all.uncheck()
      check('select all again clears it', await skipBtn.innerText() === 'Skip selected (0)')
      await rowBoxes.nth(1).check()
      await page.getByRole('button', { name: /^Flagged/ }).click()
      await page.getByRole('button', { name: /^To decide/ }).click()
      check('a tab switch clears the selection', await skipBtn.innerText() === 'Skip selected (0)' && !(await rowBoxes.nth(1).isChecked()))
      const skus = []
      for (const i of [0, 1, 2]) {
        await rowBoxes.nth(i).check()
        skus.push((await rowBoxes.nth(i).getAttribute('aria-label')).replace(/^Select /, ''))
      }
      await page.getByRole('button', { name: 'Skip selected (3)' }).click()
      await page.getByText('Skipped 3.').waitFor({ timeout: 15000 }).catch(() => {})
      check('three skips sent, each with the note', sent.length === 3 && sent.every((b) => b.action === 'skip' && b.note === 'e2e note' && /^[0-9a-f-]{36}$/.test(b.id)), JSON.stringify(sent))
      check('progress line: Skipped 3.', await page.getByText('Skipped 3.').count() === 1)
      check(`nothing written: ${skus.join(', ')} still pending`, ((await admin.from('qb_change_review_items').select('id').in('id', sent.map((b) => b.id)).eq('status', 'pending')).data ?? []).length === 3)
      await scan(page, '/admin/quickbooks-changes: rows ticked')
    }
    check('no page errors (quickbooks changes)', errors.length === 0, errors.join(' | '))
    await ctx.close()
  }
} finally {
  await browser?.close()
  for (const u of users) await cleanupUser(u.id, u.email)
  await cleanupQuickBooksRows()
  await admin.from('analytics_events').delete().like('visitor_id', 'e2etest-b-%') // this run's (and any earlier interrupted run's) test visitors
  const left = await sweepLeftovers()
  console.log(`\ncleanup: deleted ${users.length} test user(s)${left ? `, swept ${left} more` : ''}`)
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
