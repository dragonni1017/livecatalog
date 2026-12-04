'use client'

import { useId, useState } from 'react'
import { useRouter } from 'next/navigation'
import { RETURN_PHOTO_BUCKET, RETURN_PHOTO_MAX, RETURN_PHOTO_TYPES, RETURN_REASONS, type ReturnReason } from '@/lib/returns'

export interface ReturnableLine {
  id: string
  sku: string
  name: string
  /** Units not already in an open or approved request. */
  remaining: number
}

interface Props {
  reference: string
  /** The order link's ?t= token. Null when the viewer got in by signing in. */
  token: string | null
  lines: ReturnableLine[]
  closesAt: string
}

// "Request a return" on /order/<ref> (lib/returns.ts). Photos go straight to
// the private bucket through a URL /api/order-return signs, like resale
// certificates; supabase-js is loaded only when a photo is actually sent.
export default function ReturnRequestForm({ reference, token, lines, closesAt }: Props) {
  const router = useRouter()
  const fid = useId()
  const [open, setOpen] = useState(false)
  const [qty, setQty] = useState<Record<string, string>>({})
  const [reason, setReason] = useState<ReturnReason | ''>('')
  const [details, setDetails] = useState('')
  const [photos, setPhotos] = useState<File[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sent, setSent] = useState<string | null>(null)

  const closes = new Date(closesAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

  async function post(payload: Record<string, unknown>) {
    const res = await fetch('/api/order-return', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reference, token, ...payload }),
    })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(json.error || 'Something went wrong. Please try again.')
    return json
  }

  async function uploadPhoto(file: File): Promise<string> {
    const ext = (file.name.split('.').pop() ?? '').toLowerCase()
    const prep = (await post({ action: 'prepare', filename: file.name })) as { path: string; token: string }
    const { getAuthClient } = await import('@/lib/auth-client')
    const { error: upErr } = await getAuthClient()
      .storage.from(RETURN_PHOTO_BUCKET)
      .uploadToSignedUrl(prep.path, prep.token, file, { contentType: RETURN_PHOTO_TYPES[ext] })
    if (upErr) throw new Error(`Could not upload ${file.name}. Please try again.`)
    return prep.path
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    const chosen = lines
      .map((l) => ({ order_item_id: l.id, qty: Number(qty[l.id] ?? '') }))
      .filter((l) => l.qty > 0)
    if (chosen.length === 0) return setError('Enter how many of at least one item you want to return.')
    if (!reason) return setError('Choose a reason for the return.')
    setBusy(true)
    try {
      const paths: string[] = []
      for (const f of photos) paths.push(await uploadPhoto(f))
      const res = (await post({ action: 'submit', reason, details, lines: chosen, photos: paths })) as { rma_number: string }
      setSent(res.rma_number)
      router.refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send the return request.')
    } finally {
      setBusy(false)
    }
  }

  function pickPhotos(list: FileList | null) {
    if (!list) return
    const ok = [...list].filter((f) => RETURN_PHOTO_TYPES[(f.name.split('.').pop() ?? '').toLowerCase()])
    if (ok.length < list.length) setError('Photos must be JPG, PNG or WebP.')
    setPhotos((prev) => [...prev, ...ok].slice(0, RETURN_PHOTO_MAX))
  }

  if (sent) {
    return (
      <div className="rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800" role="status">
        Return request <span className="font-semibold">{sent}</span> sent. We&apos;ll email you once it&apos;s reviewed.
      </div>
    )
  }

  if (!open) {
    return (
      <div>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
        >
          Request a return
        </button>
        <p className="mt-1 text-xs text-gray-500">Damaged, wrong or missing items: request a return by {closes}.</p>
      </div>
    )
  }

  return (
    <form onSubmit={submit} className="space-y-4 rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
      <div>
        <h2 className="text-base font-semibold text-gray-900">Request a return</h2>
        <p className="text-xs text-gray-500">Enter how many of each item. Our team reviews every request and emails you.</p>
      </div>

      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-gray-500">
            <th className="pb-1 font-medium">Item</th>
            <th className="pb-1 text-right font-medium">Return qty</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {lines.map((l) => (
            <tr key={l.id}>
              <td className="py-2 pr-3">
                <span className="font-mono text-xs text-gray-500">{l.sku}</span> <span className="text-gray-900">{l.name}</span>
              </td>
              <td className="py-2 text-right">
                {l.remaining > 0 ? (
                  <span className="inline-flex items-center gap-1 text-xs text-gray-500">
                    <input
                      type="number"
                      min={0}
                      max={l.remaining}
                      step={1}
                      inputMode="numeric"
                      value={qty[l.id] ?? ''}
                      onChange={(e) => setQty({ ...qty, [l.id]: e.target.value })}
                      aria-label={`Quantity of ${l.sku} to return, up to ${l.remaining}`}
                      className="w-16 rounded-md border border-gray-300 px-2 py-1 text-right text-sm text-gray-900 focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500"
                    />
                    of {l.remaining}
                  </span>
                ) : (
                  <span className="text-xs text-gray-500">Already requested</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div>
        <label htmlFor={`${fid}-reason`} className="mb-1 block text-xs font-medium text-gray-600">Reason *</label>
        <select
          id={`${fid}-reason`}
          value={reason}
          onChange={(e) => setReason(e.target.value as ReturnReason)}
          required
          className="block w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500"
        >
          <option value="" disabled>Choose a reason…</option>
          {Object.entries(RETURN_REASONS).map(([value, label]) => (
            <option key={value} value={value}>{label}</option>
          ))}
        </select>
      </div>

      <div>
        <label htmlFor={`${fid}-details`} className="mb-1 block text-xs font-medium text-gray-600">
          Details{reason === 'other' ? ' *' : ''}
        </label>
        <textarea
          id={`${fid}-details`}
          value={details}
          onChange={(e) => setDetails(e.target.value)}
          rows={3}
          maxLength={2000}
          required={reason === 'other'}
          placeholder="What's wrong? e.g. two boxes arrived crushed"
          className="block w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500"
        />
      </div>

      <div>
        <span className="mb-1 block text-xs font-medium text-gray-600">Photos (optional, up to {RETURN_PHOTO_MAX})</span>
        <div className="flex flex-wrap items-center gap-2">
          {photos.map((f, i) => (
            <span key={`${f.name}-${i}`} className="inline-flex items-center gap-1 rounded-md bg-gray-100 px-2 py-1 text-xs text-gray-700">
              {f.name}
              <button
                type="button"
                onClick={() => setPhotos(photos.filter((_, j) => j !== i))}
                aria-label={`Remove photo ${f.name}`}
                className="text-gray-500 hover:text-red-600"
              >
                ✕
              </button>
            </span>
          ))}
          {photos.length < RETURN_PHOTO_MAX && (
            <label className="cursor-pointer rounded-md border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 focus-within:ring-2 focus-within:ring-red-500">
              + Add photos
              <input
                type="file"
                multiple
                accept=".jpg,.jpeg,.png,.webp"
                className="sr-only"
                onChange={(e) => { pickPhotos(e.target.files); e.target.value = '' }}
              />
            </label>
          )}
        </div>
      </div>

      {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{error}</p>}

      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={busy}
          className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
        >
          {busy ? 'Sending…' : 'Send return request'}
        </button>
        <button type="button" onClick={() => setOpen(false)} disabled={busy} className="text-sm text-gray-600 hover:text-gray-800">
          Cancel
        </button>
      </div>
    </form>
  )
}
