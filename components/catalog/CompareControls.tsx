'use client'

import { useEffect } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { compareHref, readCompare, saveCompare } from '@/lib/compare'
import { useCompareList } from './CompareButton'

/** /compare: take one product off the comparison and reload the page without it. */
export function RemoveFromCompare({ productId, name, shown }: { productId: string; name: string; shown: string[] }) {
  const router = useRouter()
  function remove() {
    saveCompare(readCompare().filter((x) => x !== productId))
    const rest = shown.filter((x) => x !== productId)
    router.replace(rest.length ? compareHref(rest) : '/compare?ids=')
  }
  return (
    <button type="button" onClick={remove} aria-label={`Remove ${name} from the comparison`} className="-m-1 p-1 text-xs text-gray-500 underline hover:text-red-700">
      Remove
    </button>
  )
}

/**
 * /compare with no ?ids=: open the visitor's saved list if there is one,
 * otherwise explain how to add products. A link with ids is shareable and
 * always wins over what this browser has saved.
 */
export function CompareFromStorage({ openSaved }: { openSaved: boolean }) {
  const router = useRouter()
  const list = useCompareList()
  useEffect(() => {
    if (openSaved && list.length > 0) router.replace(compareHref(list))
  }, [openSaved, list, router])
  return (
    <div className="rounded-lg border border-gray-200 bg-white px-6 py-12 text-center">
      <p className="text-base font-semibold text-gray-700">No products to compare yet.</p>
      <p className="mt-1 text-sm text-gray-600">Open a product and press <span className="font-medium">Compare</span>, then add up to three more.</p>
      <Link href="/" className="-my-2 mt-3 inline-block py-2 text-sm font-medium text-red-700 hover:text-red-800">Browse the catalog →</Link>
    </div>
  )
}
