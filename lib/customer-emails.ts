// Erply keeps several addresses in one customer email field
// ("a@x.com;b@x.com"), so matching on the whole string misses them.

/** Every address in an email field, lowercased, in order, deduped. */
export function splitCustomerEmails(field: string | null | undefined): string[] {
  const out: string[] = []
  for (const part of String(field ?? '').split(/[;,\s]+/)) {
    const e = part.trim().toLowerCase()
    if (e && e.includes('@') && !out.includes(e)) out.push(e)
  }
  return out
}
