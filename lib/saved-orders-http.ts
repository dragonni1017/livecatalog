import { NextResponse } from 'next/server'
import { createRateLimiter } from '@/lib/rate-limit'

// Shared by the /api/saved-orders and /admin/api/saved-orders routes (route
// files may only export handlers).
export const savedReadLimiter = createRateLimiter({ name: 'saved-orders-read', limit: 300, windowMs: 10 * 60_000 })
export const savedWriteLimiter = createRateLimiter({ name: 'saved-orders-write', limit: 60, windowMs: 10 * 60_000 })

export const savedUnavailable = () =>
  NextResponse.json({ error: 'Saved orders are not available yet.', unavailable: true }, { status: 503 })
export const tooMany = () => NextResponse.json({ error: 'Too many requests. Please wait a few minutes.' }, { status: 429 })
export const NO_STORE = { 'Cache-Control': 'private, no-store' }
