// Live browser checks for signed-in pages: a real Chrome (playwright-core,
// using the installed Chrome — no browser download) driven with real
// sessions. Covers what the fetch-based scripts/e2e-live.mjs can't see:
// client-side header state, the cart's saved addresses, sign-out, the rep
// tier switcher, and axe accessibility scans of states a plain page load
// misses (a cart WITH items, the /rep pages).
//
// RUNS AGAINST THE REAL SUPABASE PROJECT in .env.local, same as
// e2e-live.mjs: creates throwaway confirmed e2etest-*@example.com users,
// deletes them after, and sweeps leftovers from a crashed run. Never in CI.
//
//   1. npx next dev -p 3456   (or a production build; or point at the live site)
//   2. E2E_LIVE=1 npm run test:e2e:browser
//      E2E_BASE_URL=https://lyusa.app E2E_LIVE=1 npm run test:e2e:browser
//
// Exits 1 on any failure (accessibility violations included).

import { readFileSync } from 'node:fs'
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

async function cleanupUser(id) {
  await admin.from('customer_addresses').delete().eq('user_id', id)
  await admin.auth.admin.deleteUser(id)
}
async function sweepLeftovers() {
  const { data } = await admin.auth.admin.listUsers({ perPage: 1000 })
  const stale = (data?.users ?? []).filter((u) => u.email?.startsWith(PREFIX) && u.email.endsWith('@example.com'))
  for (const u of stale) await cleanupUser(u.id)
  return stale.length
}

// Same sign-in as e2e-live.mjs; the session cookies also go into the browser.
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
    const res = await fetch(HOST + path, { method, redirect: 'manual', headers: { 'Content-Type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined })
    return { status: res.status, json: await res.json().catch(() => null) }
  }
  return { id: data.user.id, email, call, cookies: [...jar].map(([name, value]) => ({ name, value, url: HOST })) }
}

const settle = (page, ms = 2000) => page.waitForTimeout(ms)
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

async function addFirstProductToCart(page) {
  await page.goto(HOST + '/?q=bow', { waitUntil: 'load' }); await settle(page, 1500)
  await page.getByRole('button', { name: /^(Add|Backorder):/ }).first().click(); await settle(page, 500)
  await page.goto(HOST + '/cart', { waitUntil: 'load' }); await settle(page, 2500)
}

let browser
try {
  try {
    await fetch(HOST, { method: 'HEAD' })
  } catch {
    console.error(`No server at ${HOST}. Start one with: npx next dev -p 3456`)
    process.exit(2)
  }
  browser = await chromium.launch({ channel: 'chrome' })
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
      check('header shows Login when signed out', await headerLink(page, 'Login').count() === 1)
      check('signed-out cart makes no saved-address request', addressCalls.length === 0)
    }
    await scan(page, `cart with an item (${view})`)
    await ctx.close()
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
    await addFirstProductToCart(page)
    check('no rep custom price for a customer', await page.getByRole('button', { name: 'Custom price for this order' }).count() === 0)
    check('cart offers the saved address', await page.getByLabel('Ship to a saved address').count() === 1)
    check('cart prefills the default address', await page.getByLabel('Ship to — address *').inputValue() === '12 Main St' && await page.getByLabel('City *').inputValue() === 'Austin')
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
      check('header shows the tier switcher', await page.locator('header select').count() === 1)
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
} finally {
  await browser?.close()
  for (const id of users) await cleanupUser(id)
  const left = await sweepLeftovers()
  console.log(`\ncleanup: deleted ${users.length} test user(s)${left ? `, swept ${left} more` : ''}`)
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed')
process.exit(failures ? 1 : 0)
