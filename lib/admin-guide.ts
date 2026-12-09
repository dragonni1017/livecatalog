// Text of the admin guide (/admin/guide): the daily check, the start-to-finish
// workflows used to train someone new, and each role's screens. Kept out of
// the page so tests/admin-guide.test.ts can check every link is a real admin
// screen. When a screen's buttons or behaviour change, change the steps here.

export interface Step {
  text: string
  href?: string
  link?: string
}

export interface Workflow {
  id: string
  title: string
  what: string
  steps: Step[]
  careful: string[]
}

export const WORKFLOWS: Workflow[] = [
  {
    id: 'new-customer',
    title: 'New customer: account, net terms, and their price tier',
    what:
      'There is no approval step before a customer can shop: anyone can see the standard (Retail) prices and send a quote request.' +
      'Their own price tier is something you give them, and it’s matched to them by email address.',
    steps: [
      { text: 'The customer creates an account on the website (Login at the top → “Create one”) with their email and a password. They can send quote requests without one, but they need it to get their own prices.' },
      { text: 'If they want to pay on net terms, they fill in “Apply for net terms →” at the bottom of any page. You get an email, and it appears on', link: 'Net-Terms Applications', href: '/admin/credit-applications' },
      { text: 'Open it with Details. “What we already know” shows their quotes and whether they’re in QuickBooks or Erply. Check their payment history in QuickBooks, then click Approve (pick Net 30 or Net 60) or Decline. Leave “Email …” ticked to send them the answer.' },
      { text: 'If they’re tax-exempt, they upload a resale certificate from their account page. Check it on', link: 'Resale Certificates', href: '/admin/resale-certificates' },
      { text: 'New sign-ups see no prices until approved. The dashboard shows how many are waiting; approve them (pick a tier, optionally a sales rep, and email them) on', link: 'Account approvals', href: '/admin/approvals' },
      { text: 'To give them their prices, go to', link: 'Customer Profiles', href: '/admin/customers' },
      { text: 'Click Add customer. Enter the exact email they sign in with, their name and company, pick the Price Tier, and click Save. For someone already listed, click Edit on their row and change Price Tier.' },
      { text: 'Tell them to sign in with that email. The top of the website then shows “<Tier> pricing” and every price is theirs, in the catalog, the cart and the order. Nothing emails them about it, so let them know yourself.' },
      { text: 'Their usual items: customers save them with “Save to my order guide” on a product page or a past order, then add the whole list to the cart in one click from My account. To check or adjust it for them, click Order guide on their row in', link: 'Customer Profiles', href: '/admin/customers' },
    ],
    careful: [
      'Tiers: Retail = the normal website price, what everyone sees without a tier. Exclusive = 38% off it. Wholesale = 50% off (half price). Distribution Chain = 54% off.',
      'The email must match exactly. If they sign in or order with a different email, they get standard prices.',
      'Approving net terms does not set a price tier or anything in QuickBooks. Set their terms on the QuickBooks customer yourself.',
      'A price tier set here stays on the website. It isn’t copied to Erply, WooCommerce or QuickBooks.',
      'If an order shows an amber “Buyer Discount on File” box, apply that discount in QuickBooks; it is not in the line prices.',
    ],
  },
  {
    id: 'quote-request',
    title: 'A quote request, from the customer to QuickBooks',
    what: 'Customers don’t pay on the website. They send a quote request, a person confirms it, and confirmed orders go into QuickBooks.',
    steps: [
      { text: 'The customer clicks Submit Order Request in their cart. They get an email with the reference (ORD-…), and the sales inbox gets the full order. Replying to that email goes straight to the customer.' },
      { text: 'Open', link: 'Orders → Needs follow-up', href: '/admin/orders?view=followup' },
      { text: 'Oldest first. “Waiting” turns amber after 1 work day and red after 3. Click the reference to open the order. Set Owner (follows up) to whoever is handling it.' },
      { text: 'Contact the customer to confirm items, stock and price. Then click Contacted (this emails them “someone will be in touch”).' },
      { text: 'When they confirm, click Converted. This emails them “your order is confirmed”, takes the items out of stock, and sends the order to QuickBooks. The Web Connector picks it up within about 15 minutes.' },
      { text: 'Check the order shows In QuickBooks ✓. If it doesn’t after an hour, look at the bottom of', link: 'QuickBooks Setup', href: '/admin/quickbooks' },
      { text: 'If you can’t fill it, click Lost (this emails them that it can’t be fulfilled). For a test, duplicate or spam request, pick the reason under “Test / duplicate / spam” and click Dismiss; that sends nothing.' },
    ],
    careful: [
      'Every status button emails the customer. To close old quotes you already handled by phone, use “Close, no email” on Needs follow-up.',
      'Converted can’t be taken back. Changing the status afterwards doesn’t put the stock back or take the order out of QuickBooks.',
      'Don’t key a Converted order into QuickBooks by hand while it’s waiting; the Web Connector will add it too and you’ll have two. Key by hand only if it failed or the Web Connector is down, then click Mark entered in QB.',
      'QuickBooks Setup problems: “Possible existing customer” means pick the right QuickBooks customer. “Failed syncs”: fix the reason, then Retry. “Stuck syncs”: check QuickBooks first and only Force retry if the order isn’t there.',
      'A failed sync puts the order back to New. Once Retry works, close it with “Close, no email” → Converted so the customer isn’t emailed twice.',
      'Order lines can’t be changed on the website. Change quantities or prices in QuickBooks.',
      'Out-of-stock items come through marked Backorder. Confirm timing with the customer. The sales tax on the website is only an estimate; QuickBooks works out the real tax.',
    ],
  },
  {
    id: 'products',
    title: 'Products: new containers, photos, and what shows on the website',
    what: 'Erply is the master for names, prices and stock, and the website copies it every night at about 1 AM Pacific. Photos, categories and descriptions live only on the website.',
    steps: [
      { text: 'New container: open', link: 'Receiving', href: '/admin/receiving' },
      { text: 'Upload the supplier’s “Original List” .xlsx. Check the Shipped and Received counts. Click Save counts for later, or tick “This container has not already been received.” and click Apply to add the stock in Erply.' },
      { text: 'SKUs the website doesn’t have yet appear under “New products”. Fill in name, category, price (the full Retail price: QuickBooks still has the old base price, and “Fill blank prices from QuickBooks” converts it × 2.4) and pack size (pcs in a pack, packs in a case, case count; the case count is in whatever unit is sold, so floral paper is 20/pk 60bx/cs cs.60, counted in packs), click Create in Erply, then Add created products to the catalog. They arrive hidden, at $0, needing a photo.' },
      { text: 'Products that didn’t come on a container list (from QuickBooks, the showroom, a sample): open', link: 'New products', href: '/admin/new-products' },
      { text: 'Paste the SKUs, one per line, with the barcode after each if you have it (a scanner works). Click Look up: the app proposes name, pack size, category, barcode and carton size from QuickBooks, past container lists and similar SKUs, and says where each guess came from. Fix anything, untick rows to skip, then Create. Each goes into Erply and the website, hidden at $0, needing a photo.' },
      { text: 'Photos: print the list on', link: 'Photo shot list', href: '/admin/photo-shot-list' },
      { text: 'Name each photo file by SKU (F288094.jpg, then F288094-2.jpg for extra angles). Drop them on', link: 'Catalog Cleanup → Needs photo', href: '/admin/cleanup' },
      { text: 'Check the products have a real price in Erply, then put them on the website from', link: 'Show these?', href: '/admin/show-review' },
      { text: 'Fix a single product (category, description, photo) on', link: 'Products & Stock', href: '/admin/products' },
    ],
    careful: [
      'Change names and prices in Erply. If you change them in Products & Stock, the next nightly sync puts them back (a price approved on Price review is the exception).',
      'Apply on Receiving adds stock in Erply and can’t be undone. Never apply the same container twice.',
      'A $0 product can never be shown. Price it in Erply first.',
      'Uploading a photo doesn’t put a hidden product on the website. Use Show these? or the Visible/Hidden pill.',
      'Delete is permanent, and a product that’s still in Erply comes back at the next sync. To take it off the website, hide it instead.',
      '“Hide all products without an image” on the dashboard has no confirm and no undo-all.',
      'Before Run sync now on Erply Sync, click Preview changes and check the Deactivated number. If it’s large, don’t run it.',
    ],
  },
  {
    id: 'photos',
    title: 'Product photos: naming, uploading, and checking it’s the right product',
    what: 'A photo is matched to its product by the file name alone, so the name has to be the exact SKU. Photos live only on the website (Cloudinary), not in Erply or QuickBooks.',
    steps: [
      { text: 'See which products need a photo, most worth shooting first, on', link: 'Photo shot list', href: '/admin/photo-shot-list' },
      { text: 'Name the main photo exactly like the SKU: F561936.jpg. Extra angles get -2, -3 and so on: F561936-2.jpg, F561936-3.jpg. A SKU with its own ending keeps it whole: T642208-tumbler.jpg, then T642208-tumbler-2.jpg.' },
      { text: 'Save as .jpg, .png or .webp. iPhone .heic photos aren’t accepted: change the camera to “Most Compatible” or export them as JPG first.' },
      { text: 'Drop the files on', link: 'Catalog Cleanup → Needs photo', href: '/admin/cleanup' },
      { text: 'Check the result on the product’s page, or find hidden ones with “View store with all products” on the admin dashboard. To swap one photo, use', link: 'Products & Stock', href: '/admin/products' },
    ],
    careful: [
      'Before uploading a supplier or showroom photo, compare the UPC printed on the photo with the product’s barcode in Products & Stock. Two different products can share a base SKU: T642208 is an old makeup-station toy, T642208-tumbler is the flower tumblers, and only the UPC on the photo told them apart.',
      'A file named with the bare SKU never goes onto a variant with an ending, and the other way round. Rename the file to the exact SKU you mean.',
      'A product that already has a photo is left alone; it isn’t replaced unless you choose to replace it.',
      '“(2)” at the end of a file name (a second browser download of the same file) is ignored, so it doesn’t become an extra angle.',
      'A photo doesn’t put a hidden product on the website. It still needs a price in Erply, then Show these? or the Visible/Hidden pill.',
    ],
  },
]

export const DAILY: Step[] = [
  { text: 'Waiting on people: anything that needs someone, oldest first.', href: '/admin/waiting', link: 'Waiting on people' },
  { text: 'Needs follow-up: answer new quote requests, red ones first.', href: '/admin/orders?view=followup', link: 'Needs follow-up' },
  { text: 'QuickBooks Setup: any problems listed at the bottom.', href: '/admin/quickbooks', link: 'QuickBooks Setup' },
  { text: 'Catalog health: last night’s sync ran, and nothing visible is missing a price or photo.', href: '/admin/catalog-health', link: 'Catalog health' },
  { text: 'Dashboard: every row under Background jobs is green. A red one says what’s wrong and links to the screen that fixes it (backup, clean-up, QuickBooks pulls, emails).', href: '/admin', link: 'Dashboard' },
]

export interface Task {
  screen: string
  href: string
  what: string
  steps: string[]
  after?: string
}

export const ROLES: { who: string; intro: string; tasks: Task[] }[] = [
  {
    who: 'Owner',
    intro: 'Decisions only you can make. Each one takes a click or two, and everything is logged and can be undone.',
    tasks: [
      {
        screen: 'Owner questions',
        href: '/admin/owner-questions',
        what: 'Questions that used to come as a spreadsheet: QuickBooks case counts to fix, pack layouts, and names or photos that don’t match the product.',
        steps: [
          'Read the card: photo, current name, what disagrees, and the question.',
          'Type the answer and click Save answer. Click Mark done when it’s settled (for QuickBooks fixes: Done in QuickBooks once you’ve changed it there).',
          'If the answer is a new name, edit the name box and click Send to Name review.',
        ],
        after: 'Nothing is renamed until the rename is approved on Name review.',
      },
      {
        screen: 'Show these?',
        href: '/admin/show-review',
        what: 'Hidden products that already have a photo, price, category and description. Customers have searched for many of them by SKU.',
        steps: ['For each card, click Show to put it on the website, or Keep hidden to take it off the list.'],
        after: 'Show can be undone on the “Shown now” tab; a $0 product can never be shown.',
      },
      {
        screen: 'Name review',
        href: '/admin/name-review',
        what: 'Suggested product renames, each with the reason.',
        steps: ['Check or edit the suggested name and click Rename, or click Skip to keep the current name.'],
        after: 'Rename changes the name in Erply, WooCommerce and the website, and only if nobody changed it in the meantime.',
      },
      {
        screen: 'Description review',
        href: '/admin/description-review',
        what: 'Product descriptions written from each product’s photo. Rows with a photo note are where the photo disagreed with the name or details.',
        steps: ['Compare the description with the photo, edit it if needed, and click Approve, or Skip to leave the product without one.'],
        after: 'Approve writes the description to the website only if the product still has none. A hidden product with a description, photo, price and category then shows up on Show these?.',
      },
      {
        screen: 'Credit applications',
        href: '/admin/credit-applications',
        what: 'Net-30 / net-60 requests from buyers.',
        steps: [
          'Click Details: “What we already know” shows their quotes on the site and whether they’re in QuickBooks or Erply.',
          'Check their payment history in QuickBooks (it isn’t on the website), then Approve or Decline.',
        ],
      },
    ],
  },
  {
    who: 'Price setter',
    intro: 'Prices are entered in Erply; the website only suggests and holds them.',
    tasks: [
      {
        screen: 'Price review',
        href: '/admin/price-review',
        what: 'Prices to decide, each with a suggested price and the reason.',
        steps: [
          'Check or change the price and click Approve, or Skip.',
          'To accept every suggestion on screen at once, pick the batch (and group) first, then click Approve all at the suggested price.',
        ],
        after: 'Approved prices show on the website right away and are “held” until the same price is in Erply.',
      },
      {
        screen: 'Prices to type into Erply',
        href: '/admin/price-review',
        what: 'Prices set on the website that Erply doesn’t have yet.',
        steps: ['On Price review, click Download Erply list, then enter those prices in Erply.'],
        after: 'Each one clears itself from the list once Erply matches.',
      },
    ],
  },
  {
    who: 'Sales',
    intro: 'Quote requests from customers.',
    tasks: [
      {
        screen: 'Orders → Needs follow-up',
        href: '/admin/orders?view=followup',
        what: 'Quote requests nobody has answered yet, oldest first.',
        steps: [
          'Open a request to reply to the customer as usual, or',
          'for old ones already handled by phone or email, use the “Close, no email” buttons: Contacted, Lost, or Converted (asks twice: it sends the order to QuickBooks and takes the stock out).',
          'If an amber note says the same customer sent a newer quote, Duplicate closes the old one.',
        ],
        after: '“Close, no email” never emails the customer.',
      },
      {
        screen: 'Customer sales reps',
        href: '/admin/customer-reps',
        what: 'Every QuickBooks customer and their sales rep, with counts of who has one and who doesn’t.',
        steps: [
          'Under “QuickBooks Rep field → rep account”, pick the rep account for each set of QuickBooks initials; their customers follow.',
          'Each code shows who it is from QuickBooks’ sales rep list (refreshed weekly; Refresh names from QuickBooks to update now).',
          'Where the site has a good guess it shows “Suggested: … (why)” under the code: check it, then click Use (or Use all suggestions). Show-account codes (…SHO) get a suggestion once their main code is matched.',
          'Reps are asked on their own rep page which codes are theirs. A “yes” shows in green under the code as “<rep> says this is them”: click Approve to match the code to them, or Decline. The dashboard shows “Reps named their Rep codes” while any are waiting.',
          'A suggestion marked in amber means QuickBooks has two different people who fit the same login (for example two people with the same first name): ask the rep which one they are, or wait for their answer, rather than using it.',
          'To set a rep for particular customers, filter (No rep, a rep, or search), tick them, choose the rep and click Set rep.',
        ],
        after: 'A rep set here wins over QuickBooks’ Rep field and isn’t written to QuickBooks. Reps see their customers under My customers on their rep page. Approving a rep’s answer (or picking a rep for a code yourself) declines anyone else who said that code was theirs; Use all leaves out codes a rep has answered.',
      },
      {
        screen: 'Customer info from reps',
        href: '/admin/customer-info',
        what: 'Emails, phone numbers and company names reps filled in for QuickBooks customers that are missing them.',
        steps: [
          'Key each one into the customer in QuickBooks (Download for QuickBooks gives a spreadsheet of them).',
          'Tick the ones you’ve added and click Done; Dismiss the ones that are wrong.',
          'After the next customer pull, “Mark the … already in QuickBooks done” closes any you missed.',
        ],
        after: 'Nothing here changes QuickBooks by itself. Reps see “Added to QuickBooks” on their customer page.',
      },
      {
        screen: 'Customers gone quiet',
        href: '/admin/gone-quiet',
        what: 'Customers who bought in the last 12 months but have had no QuickBooks invoice for 60+ (or 90+) days, biggest buyers first, by QuickBooks Rep code. Works before codes are matched to reps.',
        steps: [
          'Click a Rep code to see its customers, or search by name, email or phone. Download (CSV) gives the same list for a calling sheet.',
          'After each call, click Log a call, pick how it went, add a note, and Save. “Not called in 14 days” then leaves out anyone called recently.',
        ],
        after: 'Reps see their own quiet customers under My customers, with the same Log a call on each customer page. Invoice history refreshes weekly from QuickBooks.',
      },
      {
        screen: 'Calls that worked',
        href: '/admin/call-results',
        what: 'For each follow-up call, whether the customer had a QuickBooks invoice within 30 days: totals, by who called, by how the call went, and the customers who ordered.',
        steps: ['Pick the last 30 days, 90 days or year. Nothing else to do: it fills in as calls are logged and invoices are pulled.'],
        after: 'A call younger than 30 days with no invoice yet counts as still waiting, not a miss. Invoices arrive with the weekly QuickBooks pull.',
      },
    ],
  },
  {
    who: 'Office',
    intro: 'QuickBooks and paperwork.',
    tasks: [
      {
        screen: 'QuickBooks problems',
        href: '/admin/quickbooks',
        what: 'Converted orders go into QuickBooks by themselves through the Web Connector. This screen lists the ones that didn’t.',
        steps: [
          'Possible existing customer: click the right QuickBooks customer, or “Not a match — create new”.',
          'Failed syncs: fix what QuickBooks complained about, then click Retry.',
          'Stuck syncs: look for the order in QuickBooks first. Click Force retry only if it isn’t there.',
        ],
        after: 'Only key an order by hand if the Web Connector is down. Then click Mark entered in QB on the order so it isn’t entered twice.',
      },
      {
        screen: 'Resale certificates',
        href: '/admin/resale-certificates',
        what: 'Tax-exempt certificates customers uploaded.',
        steps: ['Open each one, check it, and click Verify or Reject (Reject asks for a reason).'],
        after: 'Verify makes the customer’s estimated sales tax $0 on orders shipping to that state. Prices don’t change, and the customer isn’t emailed.',
      },
      {
        screen: 'Account approvals',
        href: '/admin/approvals',
        what: 'Customers who signed up on the website but have no customer profile, so they see no prices yet. Each shows any orders and the Erply customer they most likely are.',
        steps: [
          'Check the suggested tier (it comes from their Erply group when the match is strong), pick a sales rep if they have one, and click Approve. Leave “Email them that they’re approved” ticked to tell them.',
          'Several at once: tick them, choose a tier at the top and click Approve selected.',
          'Not a wholesale customer? Click Keep at standard pricing: they stay on normal prices and leave the list.',
        ],
        after: 'They see their prices the next time they sign in. To change a tier later, use Customer profiles.',
      },
      {
        screen: 'Saved orders',
        href: '/admin/saved-orders',
        what: 'Carts that customers and reps saved from the cart (“Save order”) to finish later. They are not orders and never go to QuickBooks.',
        steps: [
          'Filter by who saved them or search a name or email; click Items to see what’s in one.',
          'Delete ones nobody needs any more (they’re kept until someone deletes them).',
        ],
        after: 'The owner resumes a saved order from their own Saved orders page and submits it like any cart; it then shows as placed.',
      },
      {
        screen: 'Returns',
        href: '/admin/returns',
        what: 'Return requests customers sent from their order page (converted orders, within 30 days). You also get an email for each one.',
        steps: [
          'Read the reason and open any photos, then click Approve or Decline. Add a note if you want; leave “Email the customer” ticked to tell them.',
          'For an approved return, issue the credit memo in QuickBooks, then tick “Credit issued in QuickBooks”.',
        ],
        after: 'Nothing changes in QuickBooks or stock automatically. The dashboard shows returns waiting for a decision or a credit.',
      },
      {
        screen: 'Server errors',
        href: '/admin/errors',
        what: 'Errors from the live site, kept for 90 days (Vercel’s own logs only last an hour). The same error is grouped with a count; emails, tokens and keys are removed before saving.',
        steps: [
          'When the dashboard shows “Server errors”, open it and send the message and route to whoever maintains the site.',
          'Once it’s fixed, click Mark resolved. If it happens again it reopens by itself.',
        ],
      },
      {
        screen: 'Backups',
        href: '/admin/backups',
        what: 'A copy of orders, customers, returns, products, prices, settings and review queues, saved every night. Kept 30 days, plus the 1st of each month for a year.',
        steps: [
          'Nothing to do day to day: the dashboard’s Background jobs panel warns if a night was missed or failed, or saved fewer tables than it should. Then it names the missing tables: usually a new migration that hasn’t been run in the Supabase SQL editor yet.',
          'Before a big change, click Run backup now.',
          'To undo a bad change to one table, follow “Restoring a table” at the bottom of the page (a dry run first; it never deletes rows).',
        ],
      },
      {
        screen: 'Invoice history',
        href: '/admin/quickbooks/customers',
        what: 'The last 12 months of QuickBooks invoices (date, customer and subtotal only), behind “last invoice” and Customers gone quiet.',
        steps: [
          'Nothing to do: it re-pulls itself weekly when Web Connector runs.',
          'To refresh now, click Pull invoice history and let Web Connector run (it shows progress).',
          'The dashboard’s Background jobs panel turns “QuickBooks invoice pull” red if it hasn’t finished in 8 days, failed, or has been stuck for a day (usually the QuickBooks PC or Web Connector is off). The customer pull and rep names have rows there too; the customer pull only runs when you click it, so it turns red after a month to remind you.',
        ],
        after: 'Invoices older than 12 months, or voided in QuickBooks, drop off at the next pull.',
      },
      {
        screen: 'Database size',
        href: '/admin/database',
        what: 'How full the database is against the Supabase plan (500 MB on the free plan), its largest tables, and what is cleared every night.',
        steps: ['Nothing to do day to day: the dashboard shows “Database nearly full” from 80%.'],
        after: 'Each night, after a good backup, old Web Connector visits (30 days), page views and searches (6 months) and change history (1 year) are deleted; hide decisions are kept. “Nightly clean-up” under Background jobs on the dashboard shows what was removed, and turns red if it failed or stopped running.',
      },
      {
        screen: 'Zero-result searches',
        href: '/admin/zero-results',
        what: 'What customers searched for and found nothing. A search synonym makes such a word also find products the catalog calls something else (“balloon” → balloons, a misspelling → the right word).',
        steps: [
          'Click Add synonym on a search, then click the suggested catalog words (or type your own, one word each) and Add synonym.',
          'Edit or Remove a synonym in the list below the form.',
        ],
        after: 'Searches pick up a change within about 5 minutes. A synonym only ever adds results; it never hides any.',
      },
    ],
  },
  {
    who: 'Warehouse & photos',
    intro: 'Things that need someone with the products in hand.',
    tasks: [
      {
        screen: 'Case-count review',
        href: '/admin/case-count-review',
        what: 'Products whose case count in the name disagrees with a shipment, QuickBooks or the box label. Shipments differ too, so pick what the warehouse actually has.',
        steps: ['Click “Use N” for the right count (or type the name) and click Change case count, or Name is right.'],
      },
      {
        screen: 'Photo shot list',
        href: '/admin/photo-shot-list',
        what: 'In-stock products that need a photo, most worth shooting first (holiday items, then what customers search for).',
        steps: [
          'Print the list (the top 50 by default) and photograph the products.',
          'Click Add photo on a product’s row (from a phone it can open the camera; pick several for extra views). Or name photos by SKU (SKU, SKU-2 …) and drop a whole folder on Cleanup → Needs photo.',
        ],
        after: 'A priced product that was hidden only for want of a photo goes on the storefront as soon as its photo is saved; the row says so. Anything hidden on purpose stays hidden, with a Show button.',
      },
    ],
  },
]

