import { getAdminClient } from '@/lib/supabase'
import type { ExtraSynonyms } from '@/lib/search-terms'

// Admin-added search synonyms (search_synonyms, migration 0099), read with the
// secret key only and kept per server instance for a few minutes, like
// lib/search-vocab.ts, so a search doesn't cost an extra query each time.
// Saving on /admin/zero-results clears this instance's copy; other instances
// pick it up within TTL_MS. Missing table (migration not applied) or any
// error -> no extra synonyms, never a broken search.

const TTL_MS = 5 * 60 * 1000
let cached: { at: number; map: ExtraSynonyms } | null = null

export interface SearchSynonym {
  id: string
  term: string
  expands_to: string[]
  note: string | null
  created_by: string | null
  created_at: string
  updated_at: string
}

export async function listSearchSynonyms(): Promise<SearchSynonym[] | null> {
  const { data, error } = await getAdminClient().from('search_synonyms').select('*').order('term')
  if (error) {
    console.error('[search-synonyms] load failed:', error.message)
    return null
  }
  return (data ?? []) as SearchSynonym[]
}

export async function loadSearchSynonyms(): Promise<ExtraSynonyms> {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.map
  const rows = await listSearchSynonyms().catch(() => null)
  const map: Record<string, string[]> = {}
  for (const r of rows ?? []) if (r.term && r.expands_to?.length) map[r.term] = r.expands_to
  cached = { at: Date.now(), map }
  return map
}

/** After a change on the admin page. */
export function clearSearchSynonymCache(): void {
  cached = null
}
