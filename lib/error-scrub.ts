// Removes secrets and personal data from error text BEFORE it is stored in
// error_log (lib/error-log.ts). Errors carry whatever the code had in hand:
// URLs with order tokens, emails, Supabase JWTs, API keys, SQL with values.
// Pure; tests/error-scrub.test.ts.

const SENSITIVE_PARAM = /\b(t|token|access_token|refresh_token|id_token|code|key|apikey|api_key|secret|password|pass|pwd|sig|signature|auth)=([^&\s"'#]+)/gi
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]+)?/g
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi
const AUTH_HEADER = /\b(authorization|cookie|set-cookie|x-api-key|apikey)(["']?\s*[:=]\s*["']?)[^\s"',;}]+/gi
const SB_COOKIE = /\bsb-[a-z0-9-]+-auth-token(?:\.\d+)?=[^;\s"']+/gi
// Supabase keys (sb_secret_/sb_publishable_), Stripe-style sk_/pk_, and long
// random-looking strings (hex / base64url >= 32 chars) are treated as keys.
const PREFIXED_KEY = /\b(sb_secret|sb_publishable|sk_live|sk_test|pk_live|pk_test)_[A-Za-z0-9_-]+/g
const LONG_TOKEN = /\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}\b/g
const PHONE = /(?<!\d)(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}(?!\d)/g

/** Values of secret-looking environment variables, longest first. */
function secretEnvValues(env: Record<string, string | undefined>): string[] {
  return Object.entries(env)
    .filter(([k, v]) => /KEY|SECRET|PASS|TOKEN|PRIVATE/i.test(k) && typeof v === 'string' && v.length >= 8)
    .map(([, v]) => v as string)
    .sort((a, b) => b.length - a.length)
}

export function scrub(text: string, env: Record<string, string | undefined> = process.env): string {
  let s = text
  for (const v of secretEnvValues(env)) s = s.split(v).join('[secret]')
  return s
    .replace(SB_COOKIE, '[session-cookie]')
    .replace(BEARER, '$1 [redacted]')
    .replace(AUTH_HEADER, '$1$2[redacted]')
    .replace(SENSITIVE_PARAM, '$1=[redacted]')
    .replace(JWT, '[jwt]')
    .replace(PREFIXED_KEY, '[key]')
    .replace(EMAIL, '[email]')
    .replace(PHONE, '[phone]')
    .replace(LONG_TOKEN, '[token]')
}

/**
 * Groups repeats of "the same" error: ids, numbers, quoted values and the
 * already-scrubbed placeholders don't make a new group.
 */
export function normalizeForFingerprint(text: string): string {
  return text
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<uuid>')
    .replace(/\b(ORD|RMA)-[\w-]+/g, '$1-<n>')
    .replace(/"[^"]{0,200}"|'[^']{0,200}'/g, '<str>')
    .replace(/\d+/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500)
}

export function truncate(text: string | null | undefined, max: number): string | null {
  if (!text) return null
  return text.length > max ? text.slice(0, max - 1) + '…' : text
}
