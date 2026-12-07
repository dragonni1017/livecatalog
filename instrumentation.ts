import type { Instrumentation } from 'next'

// Server error log (lib/error-log.ts, migration 0096, /admin/errors). Node
// runtime only; on the edge runtime both hooks do nothing. Both are no-ops
// outside the production deployment (errorLogEnabled).

export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return
  const { installConsoleCapture } = await import('./lib/error-log')
  installConsoleCapture()
}

export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return
  try {
    const { captureRequestError } = await import('./lib/error-log')
    await captureRequestError(err, request, context)
  } catch {
    // a failing log must never make an error worse
  }
}
