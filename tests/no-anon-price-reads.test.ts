import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// Migration 0095 takes the price columns away from Supabase's public keys
// (anon + authenticated). Any code that reads products with those keys would
// then fail (select=* or a price column) or, before 0095, leak prices. So the
// rule is simple: products is read ONLY through the server-side secret key
// (getAdminClient). Static scan of app/, components/ and lib/.

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return name === 'node_modules' ? [] : sourceFiles(p)
    return /\.(ts|tsx|mjs|js)$/.test(name) ? [p] : []
  })
}

const files = ['app', 'components', 'lib'].flatMap(sourceFiles).map((p) => ({ path: p.replace(/\\/g, '/'), src: readFileSync(p, 'utf8') }))

// The public client from lib/supabase.ts, and the browser / signed-in-user
// clients (they carry the anon or authenticated role, never the secret key).
const usesAnonClient = (src: string) => /import\s*\{[^}]*\bsupabase\b[^}]*\}\s*from\s*['"](@\/lib\/supabase|\.\.?\/(lib\/)?supabase)['"]/.test(src)
const usesUserClient = (src: string) => /\b(getAuthClient|createBrowserClient|getServerAuthClient|getRecoveryClient)\b/.test(src)

export function anonProductReads(src: string): string[] {
  const hits: string[] = []
  // supabase.from('products') / supabase\n  .from("products")
  for (const m of src.matchAll(/\bsupabase\s*\.from\(\s*['"`]products['"`]\s*\)/g)) hits.push(m[0].replace(/\s+/g, ' '))
  // an anon query embedding products, e.g. supabase.from('categories').select('*, products(*)')
  for (const m of src.matchAll(/\bsupabase\s*\.from\([^)]*\)\s*\.select\(\s*['"`][^'"`]*\bproducts\s*[(!][^'"`]*['"`]/g)) hits.push(m[0].replace(/\s+/g, ' '))
  return hits
}

describe('products is never read with a public key', () => {
  it('the anon client (lib/supabase.ts `supabase`) never reads products', () => {
    // Any `supabase.from('products')` counts: `supabase` is the anon export or
    // a local user/browser client everywhere, except a file that binds it to
    // the secret key itself (`const supabase = getAdminClient()`).
    const offenders = files
      .filter((f) => f.path !== 'lib/supabase.ts' && (usesAnonClient(f.src) || !/\bsupabase\s*=\s*getAdminClient\(\)/.test(f.src)))
      .flatMap((f) => anonProductReads(f.src).map((h) => `${f.path}: ${h}`))
    expect(offenders).toEqual([])
  })

  it('browser / signed-in-user clients never read products', () => {
    const offenders = files
      .filter((f) => usesUserClient(f.src) && /\.from\(\s*['"`]products['"`]\s*\)/.test(f.src))
      // A file may hold both a user client (for auth) and getAdminClient (for
      // data); only flag it when it has no secret-key client at all.
      .filter((f) => !/\bgetAdminClient\b/.test(f.src))
      .map((f) => f.path)
    expect(offenders).toEqual([])
  })

  it('the scan itself catches the patterns it should', () => {
    expect(anonProductReads(`const { data } = await supabase\n  .from('products')\n  .select('*')`)).toHaveLength(1)
    expect(anonProductReads(`supabase.from("products").select("id")`)).toHaveLength(1)
    expect(anonProductReads(`supabase.from('categories').select('*, products(price_cents)')`)).toHaveLength(1)
    expect(anonProductReads(`getAdminClient().from('products').select('*')`)).toEqual([])
    expect(anonProductReads(`supabase.from('categories').select('*')`)).toEqual([])
  })
})
