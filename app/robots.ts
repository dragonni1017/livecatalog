import type { MetadataRoute } from 'next'

// Per-person and signed-in pages (cart, account, orders, order status and
// quote links, rep pages) hold nothing for a search engine; they need a
// login or a private link anyway.
export const DISALLOW = [
  '/admin', '/api', '/rep', '/cart', '/account', '/my-orders', '/saved-orders',
  '/favorites', '/order/', '/quote/', '/login', '/register', '/reset-password', '/enter',
]

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      disallow: DISALLOW,
    },
    sitemap: 'https://lyusa.app/sitemap.xml',
  }
}
