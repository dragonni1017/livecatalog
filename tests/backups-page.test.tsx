import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

// /admin/backups renders without the bucket (migration 0098 not applied) and
// with a night's manifest. Storage is faked; nothing is read or written live.
const state = vi.hoisted(() => ({ bucket: false as boolean, manifest: null as unknown }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }))
vi.mock('../lib/supabase', () => ({
  getAdminClient: () => ({
    storage: {
      getBucket: async () => (state.bucket ? { data: { id: 'backups' }, error: null } : { data: null, error: { message: 'Bucket not found' } }),
      from: () => ({
        list: async () => ({ data: state.bucket ? [{ name: '2026-12-07' }] : [], error: null }),
        download: async () => ({ data: state.manifest ? new Blob([JSON.stringify(state.manifest)]) : null, error: null }),
      }),
    },
  }),
}))

const { default: BackupsPage } = await import('../app/admin/backups/page')

describe('/admin/backups', () => {
  it('before migration 0098: says to run it, no Run button', async () => {
    state.bucket = false
    const html = renderToStaticMarkup(await BackupsPage())
    expect(html).toContain('0098_backups.sql')
    expect(html).not.toContain('<button') // the hint mentions the button; it isn't shown yet
  })

  it('lists a night with its tables and download links', async () => {
    state.bucket = true
    state.manifest = {
      date: '2026-12-07', startedAt: '', finishedAt: '', durationMs: 1, dry: false, pruned: [],
      tables: [{ table: 'products', rows: 3721, bytes: 312000, file: '2026-12-07/products.json.gz' }],
      skipped: [], totalRows: 3721, totalBytes: 312000,
    }
    const html = renderToStaticMarkup(await BackupsPage())
    expect(html).toContain('2026-12-07')
    expect(html).toContain('3,721')
    expect(html).toContain('/admin/api/backups?file=2026-12-07%2Fproducts.json.gz')
    expect(html).toMatch(/<button[^>]*>Run backup now<\/button>/)
    expect(html).toContain('Restoring a table')
  })
})
