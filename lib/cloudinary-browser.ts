// Browser-direct Cloudinary upload, shared by the photo screens
// (components/admin/CleanupPhotoDrop.tsx, components/admin/ShotRowPhoto.tsx).
// The bytes go straight from the browser to api.cloudinary.com, signed per
// public id by /admin/api/cleanup/photo-signature: a Vercel function body is
// capped at 4.5 MB, and one phone photo can be half of that. Returns the raw
// secure_url; no transformation is ever added here (widths are applied at
// render time by lib/image.ts).

export interface CloudinarySigned {
  cloudName: string
  apiKey: string
  timestamp: number
  signatures: Record<string, string>
}

export async function uploadToCloudinaryDirect(signed: CloudinarySigned, publicId: string, file: File): Promise<string> {
  const form = new FormData()
  form.append('file', file)
  form.append('api_key', signed.apiKey)
  form.append('timestamp', String(signed.timestamp))
  form.append('public_id', publicId)
  form.append('signature', signed.signatures[publicId])
  const res = await fetch(`https://api.cloudinary.com/v1_1/${signed.cloudName}/image/upload`, {
    method: 'POST',
    body: form,
  })
  let json: { secure_url?: string; error?: { message?: string } } | null = null
  try {
    json = await res.json()
  } catch {
    // fall through to the status below
  }
  if (!res.ok || !json?.secure_url) {
    throw new Error(json?.error?.message || `Cloudinary returned ${res.status}`)
  }
  return json.secure_url
}
