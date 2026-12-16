import { revalidatePath } from 'next/cache'

// Product pages are cached for 10 minutes (app/(catalog)/product/[id]/page.tsx,
// revalidate = 600). An admin edit or hide/show clears that product's page at
// once, so the change shows on the next visit. Automatic changes (nightly
// sync, photo release) just wait out the 10 minutes. Never throws: outside a
// request (scripts, tests) there is no cache to clear.
export function refreshProductPage(id: string): void {
  try {
    revalidatePath(`/product/${id}`)
  } catch {
    // no Next request context
  }
}
