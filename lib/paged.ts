// Reading a whole table past PostgREST's 1,000-row page cap, several pages at
// a time instead of one after another. Measured 2026-12-08 on the gone-quiet
// pages: 26 one-by-one invoice queries took ~4.5 s, the same rows in parallel
// pages ~0.5 s. The page function must use a stable order (e.g. by id), or
// rows can repeat or go missing between pages.

type Page<T> = (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { code?: string; message?: string } | null }>

export const PAGE_SIZE = 1000

/**
 * Every row, `width` pages per round trip. Stops at the first short page.
 * On an error returns the rows read so far and the error (callers decide).
 */
export async function readPages<T>(page: Page<T>, width = 4): Promise<{ rows: T[]; error: { code?: string; message?: string } | null }> {
  const rows: T[] = []
  for (let base = 0; ; base += width * PAGE_SIZE) {
    const batch = await Promise.all(Array.from({ length: width }, (_, k) => page(base + k * PAGE_SIZE, base + (k + 1) * PAGE_SIZE - 1)))
    for (const { data, error } of batch) {
      if (error) return { rows, error }
      rows.push(...(data ?? []))
      if (!data || data.length < PAGE_SIZE) return { rows, error: null }
    }
  }
}
