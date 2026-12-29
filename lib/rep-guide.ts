// Text of the rep quick start (/rep/guide): one printable page for a sales
// rep's first week. Kept out of the page so tests/rep-guide.test.ts can check
// every link is a real page. Written 2026-12-29, when 11 rep accounts had
// placed no orders, logged no calls and saved no orders in 90 days. When a
// rep screen's buttons or behaviour change, change the steps here.

export interface RepStep {
  text: string
  href?: string
  link?: string
}

export interface RepTask {
  id: string
  title: string
  steps: RepStep[]
  /** Things that surprise people the first time. */
  note?: string
}

export const SIGN_IN: RepStep[] = [
  { text: 'Go to lyusa.app/rep/login. Enter your Email and Password, then Sign In.', href: '/rep/login', link: 'lyusa.app/rep/login' },
  { text: 'If it asks for a 6-digit code, open your authenticator app (set it up once on 2FA setup) and type the code, then Verify Code.', href: '/rep/2fa-setup', link: '2FA setup' },
  { text: 'You land on the catalog, signed in as a rep. Your own page is Rep Account (lyusa.app/rep): start there every day.', href: '/rep', link: 'Rep Account' },
]

export const DAILY: RepStep[] = [
  { text: 'Call next: your biggest buyers who have gone quiet for 60+ days and haven’t been called in two weeks.', href: '/rep', link: 'Call next' },
  { text: 'Due to reorder: customers who usually buy something about now.', href: '/rep', link: 'Due to reorder' },
  { text: 'My quotes: anything marked “Yours to follow up”.', href: '/rep/quotes', link: 'My quotes' },
]

export const TASKS: RepTask[] = [
  {
    id: 'find',
    title: 'Find a customer',
    steps: [
      { text: 'Open My customers. Search by name, email or phone. “Gone quiet” shows who hasn’t bought in a while.', href: '/rep/customers', link: 'My customers' },
      { text: 'Click a name for their page: contact details, what they usually buy, past invoices, calls and orders.' },
    ],
    note: 'You only see your own customers. Someone missing? On Rep Account, answer “Which QuickBooks Rep code is yours?” (Yes, that’s me); once the office confirms, those customers appear.',
  },
  {
    id: 'call',
    title: 'Log a call',
    steps: [
      { text: 'On the customer’s page, under Calls, click Log a call.' },
      { text: 'Pick how it went (Talked to them, Will order, Left a message, No answer, Not interested, Other), add a note if useful, and Save.' },
    ],
    note: 'Logged calls keep a customer off your Call next list for two weeks, and the office sees them.',
  },
  {
    id: 'order',
    title: 'Place an order for a customer',
    steps: [
      { text: 'On the customer’s page, click Start an order for … (or “Start an order with the N due items” under Usually buys).' },
      { text: 'Check the price tier in Rep pricing at the top of the page, then add products as usual.' },
      { text: 'Open the cart. Pick yourself under Placed by (rep), add the PO number, ship-to address and ship-by date, and click Submit Order Request.' },
    ],
    note: 'The customer gets a confirmation email and the office takes it from there. A custom price on a product holds the order until a manager approves it.',
  },
  {
    id: 'quote',
    title: 'Send a quote and let the customer approve it',
    steps: [
      { text: 'Build the cart, then Save order… and give it a name and the customer’s email.' },
      { text: 'On Saved orders, click Share quote with customer, then Copy the link and send it to them yourself (email or text).', href: '/saved-orders', link: 'Saved orders' },
      { text: 'They click Approve this quote (or Ask for changes). You get an email. Then Resume the saved order and Submit Order Request.' },
    ],
    note: 'No email goes to the customer when you share a quote: you send the link. Approving doesn’t place the order; you do, from the saved order.',
  },
  {
    id: 'line-card',
    title: 'Print a line card',
    steps: [
      { text: 'Open Line card PDF. Pick categories (or paste SKUs), choose the prices to show, then Build line card.', href: '/rep/line-card', link: 'Line card PDF' },
      { text: 'Print / Save as PDF. Turn off “Headers and footers” in the print box for a clean page.' },
    ],
  },
  {
    id: 'info',
    title: 'Fix a customer’s missing email or phone',
    steps: [
      { text: 'On the customer’s page, under Suggest missing info, fill in what you know and click Send to the office.' },
    ],
    note: 'The office adds it to QuickBooks; your suggestion shows its status until then.',
  },
]
