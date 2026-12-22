// Every row of a query, 1,000 at a time: PostgREST returns at most 1,000 rows
// per request, so a plain select quietly stops there. `q(from, to)` must
// apply a stable .order() and .range(from, to). Throws on the first error.
export async function readAll<T>(q: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = []
  for (let f = 0; ; f += 1000) {
    const { data, error } = await q(f, f + 999)
    if (error) throw new Error(error.message)
    out.push(...((data ?? []) as T[]))
    if (!data || (data as T[]).length < 1000) break
  }
  return out
}

/** Splits ids for .in() filters (long lists make the request URL too long). */
export function chunks<T>(xs: T[], size = 100): T[][] {
  const out: T[][] = []
  for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size))
  return out
}
