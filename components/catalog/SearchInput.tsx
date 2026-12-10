'use client'

import { useRouter, useSearchParams } from 'next/navigation'
import Image from 'next/image'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import BarcodeScanner from './BarcodeScanner'
import { resolveCdnImage } from '@/lib/image'
import { track } from '@/lib/track'

// The full hint ("Search by name or SKU...") is cut to "Search b" on a phone,
// where the box is narrow; phones get "Search..." (the aria-label stays full).
const WIDE = '(min-width: 640px)'
const subscribeWide = (cb: () => void) => {
  const m = window.matchMedia(WIDE)
  m.addEventListener('change', cb)
  return () => m.removeEventListener('change', cb)
}
const isWide = () => window.matchMedia(WIDE).matches

interface SuggestResult {
  id: string
  sku: string
  name: string
  /** null while prices are for approved customers only (migration 0093). */
  price_cents: number | null
  image_url: string | null
  category_name: string | null
}

export default function SearchInput() {
  const router = useRouter()
  const searchParams = useSearchParams()
  // Server render assumes a wide screen; a phone switches to the short hint on hydration.
  const wide = useSyncExternalStore(subscribeWide, isWide, () => true)

  // Controlled input value — initialized from URL on mount
  const [value, setValue] = useState(searchParams.get('q') ?? '')
  const [results, setResults] = useState<SuggestResult[]>([])
  // Set when the typed words found nothing and these are for a corrected
  // or shortened search (lib/search-forgive.ts).
  const [searchedFor, setSearchedFor] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [open, setOpen] = useState(false)
  const [highlightIdx, setHighlightIdx] = useState(-1)

  // Track which zero-result queries we've already fired so we don't double-fire
  const firedNoResults = useRef(new Set<string>())
  const containerRef = useRef<HTMLDivElement>(null)
  const abortRef = useRef<AbortController | null>(null)

  // Sync input value when URL changes externally (e.g. browser back/forward).
  // We use a ref to track the last URL-sourced value so we only update when it
  // genuinely changes from outside (not from the user typing), avoiding an
  // infinite-loop or cascading-render lint violation.
  const lastUrlQ = useRef(searchParams.get('q') ?? '')
  const urlQ = searchParams.get('q') ?? ''
  if (urlQ !== lastUrlQ.current) {
    lastUrlQ.current = urlQ
    // Synchronous state update during render (not in an effect) is the React 18
    // recommended pattern for derived-state updates triggered by prop/context changes.
    setValue(urlQ)
  }

  // Click-outside handler: hide dropdown when user clicks away
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false)
        setHighlightIdx(-1)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  // Debounced suggest fetch — 250ms after typing stops
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const debouncedSuggest = useCallback(
    debounce(async (q: string) => {
      if (q.length < 2) {
        setResults([])
        setOpen(false)
        setLoading(false)
        return
      }

      // Cancel any in-flight request
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller

      setLoading(true)
      try {
        const res = await fetch(`/api/products/suggest?q=${encodeURIComponent(q)}`, {
          signal: controller.signal,
        })
        const data: { results: SuggestResult[]; searchedFor?: string; dropped?: string[] } = await res.json()
        setResults(data.results)
        setSearchedFor(data.searchedFor ?? null)
        setOpen(true)
        setHighlightIdx(-1)

        // Zero-results tracking — fire once per unique query. A shortened
        // search still counts: the dropped word is something they wanted.
        // A corrected typo doesn't.
        if ((data.results.length === 0 || (data.dropped?.length ?? 0) > 0) && !firedNoResults.current.has(q)) {
          firedNoResults.current.add(q)
          track({ type: 'search_no_results', query: q })
        }
      } catch (err: unknown) {
        if (err instanceof Error && err.name === 'AbortError') return
        setResults([])
        setOpen(false)
      } finally {
        setLoading(false)
      }
    }, 250),
    []
  )

  // Grid reload only happens on explicit submit (Enter / search button tap) —
  // not per-keystroke. A per-keystroke router.push here used to race with
  // continued typing on slow (mobile) connections: the URL-sync effect above
  // would revert `value` to the stale debounced query once the slow
  // navigation resolved, which read as dropped keystrokes/lag.
  function submitSearch(query: string) {
    const trimmed = query.trim()
    const params = new URLSearchParams(searchParams.toString())
    if (trimmed) {
      params.set('q', trimmed)
    } else {
      params.delete('q')
    }
    params.delete('page')
    router.push(`/?${params.toString()}`)
    // Query-string-only navigation doesn't trigger Next's scroll-to-top.
    window.scrollTo({ top: 0 })
    setOpen(false)
    setHighlightIdx(-1)

    if (trimmed.length >= 2) track({ type: 'search', term: trimmed })
  }

  function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
    const newValue = e.target.value
    setValue(newValue)
    debouncedSuggest(newValue)
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') {
      e.preventDefault()
      if (open && highlightIdx >= 0 && results[highlightIdx]) {
        navigateToProduct(results[highlightIdx].id)
      } else {
        submitSearch(value)
      }
      return
    }

    if (!open || results.length === 0) return

    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setHighlightIdx(prev => (prev + 1) % results.length)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setHighlightIdx(prev => (prev <= 0 ? results.length - 1 : prev - 1))
    } else if (e.key === 'Escape') {
      setOpen(false)
      setHighlightIdx(-1)
    }
  }

  function navigateToProduct(id: string) {
    setOpen(false)
    setHighlightIdx(-1)
    router.push(`/product/${id}`)
  }

  function handleScan(barcode: string) {
    setValue(barcode)
    setOpen(false)
    setHighlightIdx(-1)
    router.push(`/?q=${encodeURIComponent(barcode)}`)
  }

  return (
    <div ref={containerRef} className="relative w-full max-w-sm">
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          submitSearch(value)
        }}
      >
        {/* Search input with magnifying glass submit button */}
        <div className="relative flex-1">
          <button
            type="submit"
            aria-label="Search"
            className="absolute inset-y-0 left-0 flex items-center pl-3 pr-2 text-gray-500 hover:text-gray-600"
          >
            <svg
              className="h-4 w-4"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
              />
            </svg>
          </button>
          <input
            type="search"
            value={value}
            onChange={handleChange}
            onKeyDown={handleKeyDown}
            onFocus={() => { if (results.length > 0) setOpen(true) }}
            placeholder={wide ? 'Search by name or SKU...' : 'Search...'}
            aria-label="Search products by name or SKU"
            autoComplete="off"
            className="block w-full rounded-md border border-gray-300 bg-white py-2 pl-9 pr-3 text-sm text-gray-900 placeholder-gray-400 focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500"
          />

          {/* Loading spinner — shown inside input right side while fetching suggestions */}
          {loading && (
            <div className="pointer-events-none absolute inset-y-0 right-2 flex items-center">
              <div className="h-4 w-4 animate-spin rounded-full border-2 border-gray-300 border-t-red-500" />
            </div>
          )}
        </div>

        {/* Barcode scanner button */}
        <BarcodeScanner onScan={handleScan} />
      </form>

      {/* Autosuggest dropdown */}
      {open && results.length > 0 && (
        <div className="absolute top-full left-0 right-0 z-50 mt-1 rounded-xl border border-gray-200 bg-white shadow-lg overflow-hidden">
        {searchedFor && (
          <p className="border-b border-gray-100 px-4 py-2 text-xs text-gray-600">
            Showing results for <span className="font-semibold text-gray-900">{searchedFor}</span>
          </p>
        )}
        <ul role="listbox" aria-label="Product suggestions">
          {results.map((item, idx) => (
            <li
              key={item.id}
              role="option"
              aria-selected={idx === highlightIdx}
              onMouseDown={() => navigateToProduct(item.id)}
              onMouseEnter={() => setHighlightIdx(idx)}
              className={`flex items-center gap-3 px-4 py-2.5 cursor-pointer ${
                idx === highlightIdx ? 'bg-red-50' : 'hover:bg-gray-50'
              }`}
            >
              {/* Product image or placeholder */}
              <div className="flex-shrink-0 w-10 h-10 rounded overflow-hidden bg-gray-100">
                {item.image_url ? (
                  <Image
                    // Sized by Cloudinary rather than handed raw to Vercel's
                    // optimizer: the browser result is tiny either way, but
                    // this stops the optimizer pulling a multi-MB original
                    // from origin (and burning a transformation) per suggestion.
                    src={resolveCdnImage(item.image_url, 80) ?? item.image_url}
                    alt={item.name}
                    width={40}
                    height={40}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full bg-gray-200" />
                )}
              </div>

              {/* Name + SKU + category */}
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-gray-900 truncate">{item.name}</p>
                <p className="text-xs text-gray-500 truncate">SKU: {item.sku}</p>
              </div>

              {/* Category badge: wide screens only, it squeezed names to one letter on a phone */}
              {item.category_name && (
                <span className="hidden flex-shrink-0 text-xs bg-gray-100 text-gray-600 rounded px-2 py-0.5 sm:inline">
                  {item.category_name}
                </span>
              )}
            </li>
          ))}
        </ul>
        </div>
      )}
    </div>
  )
}

// Simple debounce utility
function debounce<T extends unknown[]>(fn: (...args: T) => void, delay: number) {
  let timer: ReturnType<typeof setTimeout>
  return (...args: T) => {
    clearTimeout(timer)
    timer = setTimeout(() => fn(...args), delay)
  }
}
