// Rep quote constants and types safe for the browser (components import
// these); the server side is lib/quotes.ts.

export type QuoteResponse = 'approved' | 'changes'
export const QUOTE_MESSAGE_MAX = 1000

export interface ShareState {
  token: string | null
  sharedAt: string | null
  response: QuoteResponse | null
  respondedAt: string | null
  message: string | null
}
