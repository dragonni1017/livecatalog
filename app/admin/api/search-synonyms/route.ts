import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { getActorEmail } from '@/lib/auth-server'
import { logAudit } from '@/lib/audit'
import { parseSynonymInput, synonymCandidates } from '@/lib/search-terms'
import { clearSearchSynonymCache, listSearchSynonyms } from '@/lib/search-synonyms'
import { loadSearchVocabulary } from '@/lib/search-vocab'

export const dynamic = 'force-dynamic'

// Search synonyms (migration 0099) from /admin/zero-results. Under /admin, so
// middleware.ts already requires the admin role. Every change is audit-logged
// and clears this instance's synonym cache (others refresh within 5 minutes).
//
// GET                      -> { synonyms }
// GET ?suggest=<word>      -> { candidates } (catalog words it might mean)
// POST   { term, expandsTo, note? }       -> create
// PATCH  { id, expandsTo, note? }         -> edit what a term finds
// DELETE ?id=<id>                         -> remove

const MISSING = 'Couldn\'t reach the synonyms table. If this is new, run supabase/migrations/0099_search_synonyms.sql.'

export async function GET(request: NextRequest) {
  const suggest = request.nextUrl.searchParams.get('suggest')
  if (suggest !== null) {
    const vocab = await loadSearchVocabulary()
    return NextResponse.json({ candidates: vocab ? synonymCandidates(suggest, vocab) : [] })
  }
  const synonyms = await listSearchSynonyms()
  if (!synonyms) return NextResponse.json({ error: MISSING }, { status: 500 })
  return NextResponse.json({ synonyms })
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}))
    const parsed = parseSynonymInput(body.term, body.expandsTo)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 300) || null : null
    const actor = await getActorEmail()
    const db = getAdminClient()
    const { data, error } = await db
      .from('search_synonyms')
      .insert({ term: parsed.term, expands_to: parsed.expandsTo, note, created_by: actor })
      .select('*')
      .single()
    if (error) {
      if (error.code === '23505') return NextResponse.json({ error: `"${parsed.term}" already has a synonym: edit it below.` }, { status: 409 })
      console.error('[admin/search-synonyms POST]', error.message)
      return NextResponse.json({ error: MISSING }, { status: 500 })
    }
    await logAudit({ action: 'search_synonym_added', entity_type: 'search_synonym', entity_id: data.id, entity_label: parsed.term, new_value: parsed.expandsTo.join(', '), performed_by: actor })
    clearSearchSynonymCache()
    return NextResponse.json({ synonym: data }, { status: 201 })
  } catch (err) {
    console.error('[admin/search-synonyms POST] error:', err)
    return NextResponse.json({ error: 'Could not save the synonym.' }, { status: 500 })
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}))
    const id = typeof body.id === 'string' ? body.id : ''
    if (!id) return NextResponse.json({ error: 'Missing id' }, { status: 400 })
    const db = getAdminClient()
    const { data: existing } = await db.from('search_synonyms').select('id, term, expands_to').eq('id', id).maybeSingle()
    if (!existing) return NextResponse.json({ error: 'Synonym not found.' }, { status: 404 })
    const parsed = parseSynonymInput(existing.term, body.expandsTo)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 300) || null : undefined
    const { data, error } = await db
      .from('search_synonyms')
      .update({ expands_to: parsed.expandsTo, ...(note !== undefined ? { note } : {}), updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('*')
      .single()
    if (error) throw new Error(error.message)
    const actor = await getActorEmail()
    await logAudit({ action: 'search_synonym_changed', entity_type: 'search_synonym', entity_id: id, entity_label: existing.term, old_value: (existing.expands_to ?? []).join(', '), new_value: parsed.expandsTo.join(', '), performed_by: actor })
    clearSearchSynonymCache()
    return NextResponse.json({ synonym: data })
  } catch (err) {
    console.error('[admin/search-synonyms PATCH] error:', err)
    return NextResponse.json({ error: 'Could not save the synonym.' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const id = request.nextUrl.searchParams.get('id') ?? ''
    if (!id) return NextResponse.json({ error: 'Missing id' }, { status: 400 })
    const db = getAdminClient()
    const { data: existing } = await db.from('search_synonyms').select('id, term, expands_to').eq('id', id).maybeSingle()
    if (!existing) return NextResponse.json({ error: 'Synonym not found.' }, { status: 404 })
    const { error } = await db.from('search_synonyms').delete().eq('id', id)
    if (error) throw new Error(error.message)
    const actor = await getActorEmail()
    await logAudit({ action: 'search_synonym_removed', entity_type: 'search_synonym', entity_id: id, entity_label: existing.term, old_value: (existing.expands_to ?? []).join(', '), performed_by: actor })
    clearSearchSynonymCache()
    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error('[admin/search-synonyms DELETE] error:', err)
    return NextResponse.json({ error: 'Could not remove the synonym.' }, { status: 500 })
  }
}
