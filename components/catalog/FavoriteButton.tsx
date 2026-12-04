'use client'

import { useFavorites, type FavoriteItem } from '@/lib/favorites-context'

interface FavoriteButtonProps {
  item: FavoriteItem
  // 'card' (default) floats over the top-right corner of a ProductCard.
  // 'detail' renders inline instead, for placement next to a heading on the
  // product detail page (no absolute positioning, no parent card to float over).
  variant?: 'card' | 'detail'
}

export default function FavoriteButton({ item, variant = 'card' }: FavoriteButtonProps) {
  const { toggle, isFavorite } = useFavorites()
  const saved = isFavorite(item.id)
  const detail = variant === 'detail'

  return (
    <button
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        toggle(item)
      }}
      aria-label={saved ? 'Remove from favorites' : 'Save to favorites'}
      className={
        (detail
          ? 'inline-flex shrink-0 items-center gap-1.5 rounded-md border border-gray-200 px-2.5 py-1.5 text-sm font-medium '
          : 'absolute top-2 right-2 z-10 rounded-full p-1.5 ') +
        'transition-colors ' +
        (saved
          ? 'text-red-500 hover:text-red-600'
          : 'text-gray-500 hover:text-red-400')
      }
    >
      {detail && (saved ? 'Saved' : 'Save')}
      {saved ? (
        /* Filled heart */
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          fill="currentColor"
          className="h-5 w-5"
          aria-hidden="true"
        >
          <path d="M11.645 20.91l-.007-.003-.022-.012a15.247 15.247 0 01-.383-.218 25.18 25.18 0 01-4.244-3.17C4.688 15.36 2.25 12.174 2.25 8.25 2.25 5.322 4.714 3 7.688 3A5.5 5.5 0 0112 5.052 5.5 5.5 0 0116.313 3c2.973 0 5.437 2.322 5.437 5.25 0 3.925-2.438 7.111-4.739 9.256a25.175 25.175 0 01-4.244 3.17 15.247 15.247 0 01-.383.219l-.022.012-.007.004-.003.001a.752.752 0 01-.704 0l-.003-.001z" />
        </svg>
      ) : (
        /* Outline heart */
        <svg
          xmlns="http://www.w3.org/2000/svg"
          fill="none"
          viewBox="0 0 24 24"
          strokeWidth={1.5}
          stroke="currentColor"
          className="h-5 w-5"
          aria-hidden="true"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M21 8.25c0-2.485-2.099-4.5-4.688-4.5-1.935 0-3.597 1.126-4.312 2.733-.715-1.607-2.377-2.733-4.313-2.733C5.1 3.75 3 5.765 3 8.25c0 7.22 9 12 9 12s9-4.78 9-12z"
          />
        </svg>
      )}
    </button>
  )
}
