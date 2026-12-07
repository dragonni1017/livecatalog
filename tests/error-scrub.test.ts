import { describe, expect, it } from 'vitest'
import { normalizeForFingerprint, scrub, truncate } from '@/lib/error-scrub'

const env = { SUPABASE_SERVICE_ROLE_KEY: 'super-secret-service-key-123', TITAN_SMTP_PASS: 'hunter2hunter2', PUBLIC_THING: 'not-a-secret-value' }

describe('scrub', () => {
  it('removes emails, order tokens and query-string secrets', () => {
    const s = scrub('GET /order/ORD-2026-0142?t=abcDEF123456&ref=x failed for jane.doe@shop.com (password=letmein)', env)
    expect(s).not.toMatch(/jane\.doe|abcDEF123456|letmein/)
    expect(s).toContain('[email]')
    expect(s).toContain('t=[redacted]')
    expect(s).toContain('ref=x')
    expect(s).toContain('ORD-2026-0142') // order references are fine to keep
  })

  it('removes JWTs, bearer tokens, auth headers and Supabase session cookies', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456ghi'
    const s = scrub(`token ${jwt}; Authorization: Bearer abc.def.ghi; cookie: sb-proj-auth-token.0=base64-xyz; "apikey":"sb_secret_ABCdef123"`, env)
    expect(s).not.toMatch(/eyJhbGci|abc\.def\.ghi|base64-xyz|sb_secret_ABCdef123/)
  })

  it('replaces the values of secret environment variables wherever they appear', () => {
    const s = scrub('connect failed with key super-secret-service-key-123 and pass hunter2hunter2, flag not-a-secret-value', env)
    expect(s).toBe('connect failed with key [secret] and pass [secret], flag not-a-secret-value')
  })

  it('removes long random-looking tokens and phone numbers, keeps ordinary words and paths', () => {
    const s = scrub('upload 0f8fad5bd9cb469fa16570867728950e1234 by (626) 552-4120 at /admin/api/returns', env)
    expect(s).toBe('upload [token] by [phone] at /admin/api/returns')
  })
})

describe('normalizeForFingerprint', () => {
  it('treats the same error with different ids and numbers as one', () => {
    const a = normalizeForFingerprint('Order 3c1f9a2e-0000-4000-8000-000000000001 failed after 3 tries for ORD-2026-0142')
    const b = normalizeForFingerprint('Order 9d2e8b1a-1111-4111-8111-111111111111 failed after 7 tries for ORD-2026-0999')
    expect(a).toBe(b)
  })
})

describe('truncate', () => {
  it('caps length and keeps short text', () => {
    expect(truncate('x'.repeat(10), 5)).toBe('xxxx…')
    expect(truncate('abc', 5)).toBe('abc')
    expect(truncate(null, 5)).toBeNull()
  })
})
