'use client'

import { useEffect, useId, useRef, useState } from 'react'

export interface ZeroTerm {
  query: string
  count: number
  lastSeen: string // already formatted
}
export interface SynonymRow {
  id: string
  term: string
  expands_to: string[]
  note: string | null
  created_by: string | null
}

const withoutKey = (o: Record<string, string>, k: string) => Object.fromEntries(Object.entries(o).filter(([key]) => key !== k))

// Zero-result searches + search synonyms (migration 0099, lib/search-synonyms.ts).
// "Add synonym" on a row prefills the form; the form suggests catalog words
// (GET ?suggest=) the admin can click to add. Saving takes effect within
// about 5 minutes on every server.
export default function SynonymManager({ terms, initialSynonyms, loadError }: { terms: ZeroTerm[]; initialSynonyms: SynonymRow[]; loadError: boolean }) {
  const fid = useId()
  const [synonyms, setSynonyms] = useState(initialSynonyms)
  const [term, setTerm] = useState('')
  const [words, setWords] = useState('')
  const [note, setNote] = useState('')
  const [candidates, setCandidates] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<string | null>(null)
  const [editing, setEditing] = useState<Record<string, string>>({})
  const formRef = useRef<HTMLFormElement>(null)
  const termRef = useRef<HTMLInputElement>(null)

  const byTerm = new Map(synonyms.map((s) => [s.term, s]))
  const firstWord = (q: string) => q.trim().toLowerCase().split(/\s+/)[0] ?? ''

  // Suggestions for the term being added (debounced).
  useEffect(() => {
    const t = term.trim()
    if (t.length < 3) return
    let stale = false
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/admin/api/search-synonyms?suggest=${encodeURIComponent(t)}`)
        const json = await res.json()
        if (!stale) setCandidates(Array.isArray(json.candidates) ? json.candidates : [])
      } catch {
        if (!stale) setCandidates([])
      }
    }, 300)
    return () => { stale = true; clearTimeout(timer) }
  }, [term])

  function startAdd(q: string) {
    setTerm(firstWord(q))
    setWords('')
    setNote(q.trim().includes(' ') ? `From the search "${q.trim()}"` : '')
    setError(null)
    setSaved(null)
    formRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
    setTimeout(() => termRef.current?.focus(), 50)
  }

  function addWord(w: string) {
    const list = words.split(/[\s,]+/).filter(Boolean)
    if (!list.includes(w)) setWords([...list, w].join(', '))
  }

  async function send(method: string, body?: unknown, query = '') {
    const res = await fetch(`/admin/api/search-synonyms${query}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(json.error || 'Something went wrong.')
    return json
  }

  async function add(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true); setError(null); setSaved(null)
    try {
      const { synonym } = await send('POST', { term, expandsTo: words, note })
      setSynonyms((s) => [...s, synonym].sort((a, b) => a.term.localeCompare(b.term)))
      setSaved(`"${synonym.term}" now also finds ${synonym.expands_to.join(', ')}.`)
      setTerm(''); setWords(''); setNote(''); setCandidates([])
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.')
    } finally {
      setBusy(false)
    }
  }

  async function saveEdit(s: SynonymRow) {
    setBusy(true); setError(null)
    try {
      const { synonym } = await send('PATCH', { id: s.id, expandsTo: editing[s.id] })
      setSynonyms((list) => list.map((x) => (x.id === s.id ? synonym : x)))
      setEditing((e) => withoutKey(e, s.id))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.')
    } finally {
      setBusy(false)
    }
  }

  async function remove(s: SynonymRow) {
    if (!confirm(`Remove the synonym for "${s.term}"?`)) return
    setBusy(true); setError(null)
    try {
      await send('DELETE', undefined, `?id=${encodeURIComponent(s.id)}`)
      setSynonyms((list) => list.filter((x) => x.id !== s.id))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      {terms.length > 0 && (
        <section className="mb-8 rounded-xl border border-gray-200 bg-white overflow-hidden">
          <table className="w-full text-sm">
            <caption className="sr-only">Zero-result searches</caption>
            <thead>
              <tr className="border-b border-gray-100 bg-gray-50 text-xs font-semibold uppercase tracking-wide text-gray-500">
                <th className="px-4 py-3 text-left">Search Term</th>
                <th className="px-4 py-3 text-right">Times Searched</th>
                <th className="px-4 py-3 text-right">Last Searched</th>
                <th className="px-4 py-3 text-left">Synonym</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {terms.map((t) => {
                const s = byTerm.get(firstWord(t.query))
                return (
                  <tr key={t.query} className="hover:bg-gray-50 transition-colors">
                    <td className="px-4 py-2.5"><span className="font-mono text-gray-800">&quot;{t.query}&quot;</span></td>
                    <td className="px-4 py-2.5 text-right font-semibold text-gray-900">{t.count}</td>
                    <td className="px-4 py-2.5 text-right text-gray-500">{t.lastSeen}</td>
                    <td className="px-4 py-2.5">
                      {s ? (
                        <span className="text-xs text-gray-700">finds {s.expands_to.join(', ')}</span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => startAdd(t.query)}
                          disabled={loadError}
                          aria-label={`Add a synonym for "${t.query}"`}
                          className="rounded-md border border-gray-300 bg-white px-2 py-0.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                        >
                          Add synonym
                        </button>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </section>
      )}

      <section aria-labelledby={`${fid}-heading`} className="rounded-xl border border-gray-200 bg-white p-5">
        <h2 id={`${fid}-heading`} className="text-base font-semibold text-gray-900">Search synonyms</h2>
        <p className="mt-1 text-sm text-gray-600">
          A word customers search for that the catalog calls something else. Searching it also finds the words you list
          (one word each). Changes reach every search within about 5 minutes.
        </p>
        {loadError && (
          <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
            The synonyms table isn&apos;t there yet: run <code className="font-mono">supabase/migrations/0099_search_synonyms.sql</code>.
          </p>
        )}

        <form ref={formRef} onSubmit={add} className="mt-4 grid gap-3 sm:grid-cols-[10rem_1fr_auto] sm:items-end">
          <div>
            <label htmlFor={`${fid}-term`} className="mb-1 block text-xs font-medium text-gray-600">Search word</label>
            <input
              id={`${fid}-term`}
              ref={termRef}
              value={term}
              onChange={(e) => { setTerm(e.target.value); if (e.target.value.trim().length < 3) setCandidates([]) }}
              placeholder="balloon"
              className="block w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500"
            />
          </div>
          <div>
            <label htmlFor={`${fid}-words`} className="mb-1 block text-xs font-medium text-gray-600">Also find (comma-separated)</label>
            <input
              id={`${fid}-words`}
              value={words}
              onChange={(e) => setWords(e.target.value)}
              placeholder="balloons, latex"
              className="block w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500"
            />
          </div>
          <button
            type="submit"
            disabled={busy || loadError || !term.trim() || !words.trim()}
            className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
          >
            {busy ? 'Saving…' : 'Add synonym'}
          </button>
          <div className="sm:col-span-3">
            <label htmlFor={`${fid}-note`} className="mb-1 block text-xs font-medium text-gray-600">Note (optional)</label>
            <input
              id={`${fid}-note`}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={300}
              className="block w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500"
            />
          </div>
          {candidates.length > 0 && term.trim().length >= 3 && (
            <p className="sm:col-span-3 flex flex-wrap items-center gap-2 text-xs text-gray-600">
              Catalog words:
              {candidates.map((c) => (
                <button key={c} type="button" onClick={() => addWord(c)} className="rounded-full border border-gray-300 px-2 py-0.5 text-gray-800 hover:bg-gray-50">
                  + {c}
                </button>
              ))}
            </p>
          )}
        </form>

        {error && <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{error}</p>}
        {saved && <p className="mt-3 rounded-lg bg-green-50 px-3 py-2 text-sm text-green-800" role="status">{saved}</p>}

        {synonyms.length > 0 && (
          <table className="mt-5 w-full text-sm">
            <caption className="sr-only">Saved search synonyms</caption>
            <thead>
              <tr className="border-b border-gray-100 text-left text-xs font-semibold uppercase tracking-wide text-gray-500">
                <th className="py-2 pr-3">Search word</th>
                <th className="py-2 pr-3">Also finds</th>
                <th className="py-2 pr-3">Note</th>
                <th className="py-2"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {synonyms.map((s) => (
                <tr key={s.id}>
                  <td className="py-2 pr-3 font-mono text-gray-900">{s.term}</td>
                  <td className="py-2 pr-3">
                    {s.id in editing ? (
                      <input
                        aria-label={`Words "${s.term}" also finds`}
                        value={editing[s.id]}
                        onChange={(e) => setEditing({ ...editing, [s.id]: e.target.value })}
                        className="w-full rounded-md border border-gray-300 px-2 py-1 text-sm"
                      />
                    ) : (
                      <span className="text-gray-800">{s.expands_to.join(', ')}</span>
                    )}
                  </td>
                  <td className="py-2 pr-3 text-xs text-gray-600">{s.note ?? ''}</td>
                  <td className="py-2 text-right whitespace-nowrap">
                    {s.id in editing ? (
                      <>
                        <button type="button" onClick={() => saveEdit(s)} disabled={busy} className="rounded-md bg-gray-900 px-2 py-1 text-xs font-semibold text-white disabled:opacity-50">Save</button>{' '}
                        <button type="button" onClick={() => setEditing((e) => withoutKey(e, s.id))} className="text-xs text-gray-600 hover:text-gray-800">Cancel</button>
                      </>
                    ) : (
                      <>
                        <button type="button" onClick={() => setEditing({ ...editing, [s.id]: s.expands_to.join(', ') })} aria-label={`Edit the synonym for ${s.term}`} className="text-xs text-gray-700 underline hover:text-gray-900">Edit</button>{' '}
                        <button type="button" onClick={() => remove(s)} disabled={busy} aria-label={`Remove the synonym for ${s.term}`} className="text-xs text-red-700 underline hover:text-red-800">Remove</button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  )
}
