'use client'

import { useId, useState } from 'react'
import { readApiError } from '@/lib/admin-fetch'
import { uploadToCloudinaryDirect, type CloudinarySigned } from '@/lib/cloudinary-browser'

// "Add photo" on one row of /admin/photo-shot-list: pick (or, on a phone,
// take) one or more photos of this product. The first becomes the main photo
// (public id = SKU), the rest SKU-2, SKU-3... Same path as the Cleanup photo
// drop: signed by /admin/api/cleanup/photo-signature, uploaded browser-direct
// to Cloudinary, saved by /admin/api/cleanup/photos, which also puts the
// product on the storefront if it was hidden only for want of a photo and is
// priced (lib/photo-release.ts). A reshoot replaces the current photos.

const MAX_FILES = 8

type State =
  | { kind: 'idle' }
  | { kind: 'busy'; text: string }
  | { kind: 'done'; text: string; tone: 'shown' | 'hidden' | 'saved' }
  | { kind: 'error'; text: string }

export default function ShotRowPhoto({ sku, reshoot }: { sku: string; reshoot: boolean }) {
  const id = useId()
  const [state, setState] = useState<State>({ kind: 'idle' })

  async function onFiles(list: FileList | null) {
    const files = [...(list ?? [])].filter((f) => f.type.startsWith('image/')).slice(0, MAX_FILES)
    if (files.length === 0) return
    const publicIds = files.map((_, i) => (i === 0 ? sku : `${sku}-${i + 1}`))
    try {
      setState({ kind: 'busy', text: 'Uploading…' })
      const sigRes = await fetch('/admin/api/cleanup/photo-signature', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ publicIds }),
      })
      const sigErr = await readApiError(sigRes, 'Could not get an upload signature.')
      if (sigErr) return setState({ kind: 'error', text: sigErr })
      const signed = (await sigRes.json()) as CloudinarySigned
      const urls: string[] = []
      for (let i = 0; i < files.length; i++) {
        setState({ kind: 'busy', text: files.length > 1 ? `Uploading ${i + 1} of ${files.length}…` : 'Uploading…' })
        urls.push(await uploadToCloudinaryDirect(signed, publicIds[i], files[i]))
      }
      setState({ kind: 'busy', text: 'Saving…' })
      const saveRes = await fetch('/admin/api/cleanup/photos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: [{ sku, urls }], replace: reshoot }),
      })
      const saveErr = await readApiError(saveRes, 'Uploaded, but saving to the catalog failed.')
      if (saveErr) return setState({ kind: 'error', text: saveErr })
      const out = (await saveRes.json()) as { updated: number; skipped: string[]; failures: string[]; shownNow?: unknown[]; hiddenNow?: { priced: boolean }[] }
      if (out.failures.length) return setState({ kind: 'error', text: out.failures.join('; ') })
      if (out.skipped.length) return setState({ kind: 'error', text: 'It already has a photo now (someone added one). Reload the list.' })
      const n = files.length > 1 ? `${files.length} photos` : 'Photo'
      if (out.shownNow?.length) setState({ kind: 'done', tone: 'shown', text: `${n} saved. On the storefront now.` })
      else if (out.hiddenNow?.length) setState({ kind: 'done', tone: 'hidden', text: `${n} saved. Still hidden: ${out.hiddenNow[0].priced ? 'it was hidden by hand' : 'no price yet'}.` })
      else setState({ kind: 'done', tone: 'saved', text: `${n} saved.` })
    } catch (err) {
      setState({ kind: 'error', text: err instanceof Error ? err.message : 'Upload failed.' })
    }
  }

  const busy = state.kind === 'busy'
  return (
    <div className="print:hidden">
      {state.kind !== 'done' && (
        <label
          htmlFor={id}
          className={`inline-block cursor-pointer whitespace-nowrap rounded-md border border-gray-300 bg-white px-2.5 py-1 text-xs font-medium text-gray-800 hover:bg-gray-50 ${busy ? 'pointer-events-none opacity-50' : ''}`}
        >
          {reshoot ? 'Replace photo' : 'Add photo'}
          <span className="sr-only"> for {sku}</span>
          <input
            id={id}
            type="file"
            accept="image/*"
            multiple
            disabled={busy}
            className="sr-only"
            onChange={(e) => {
              void onFiles(e.target.files)
              e.target.value = ''
            }}
          />
        </label>
      )}
      <p
        role="status"
        aria-live="polite"
        className={`mt-1 text-xs ${
          state.kind === 'error' ? 'text-red-700' : state.kind === 'done' ? (state.tone === 'shown' ? 'font-medium text-green-700' : 'text-gray-700') : 'text-gray-600'
        }`}
      >
        {state.kind === 'idle' ? '' : state.text}
      </p>
    </div>
  )
}
