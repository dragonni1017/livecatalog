import { beforeEach, describe, expect, it, vi } from 'vitest'

// nodemailer and Supabase fakes: the "server" refuses any From in st.refused.
const st = vi.hoisted(() => ({
  refused: new Set<string>(),
  down: false,
  sent: [] as { from?: string; to: string; replyTo?: string }[],
  log: [] as Record<string, unknown>[],
}))

vi.mock('nodemailer', () => ({
  default: {
    createTransport: () => ({
      sendMail: async (m: { from?: string; to: string; replyTo?: string }) => {
        if (st.down) throw Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' })
        if (m.from && st.refused.has(m.from)) {
          throw Object.assign(new Error(`Can't send mail - all recipients were rejected: 553 5.7.1 <${m.from}>: Sender address rejected: not owned by user box@x.com`), { responseCode: 553, response: `553 5.7.1 <${m.from}>: Sender address rejected: not owned by user box@x.com` })
        }
        st.sent.push(m)
      },
    }),
  },
}))
vi.mock('../lib/supabase', () => ({
  getAdminClient: () => ({ from: () => ({ insert: async (row: Record<string, unknown>) => { st.log.push(row); return { error: null } } }) }),
}))

const { sendMail, isSenderRejected, isUndeliverableEmail, isRecipientRejected } = await import('../lib/email')

beforeEach(() => {
  Object.assign(process.env, { TITAN_SMTP_HOST: 'smtp.x', TITAN_SMTP_PORT: '465', TITAN_SMTP_USER: 'box@x.com', TITAN_SMTP_PASS: 'p', SUPABASE_SERVICE_ROLE_KEY: 'k' })
  delete process.env.REORDER_ALERT_FROM
  st.refused = new Set(); st.down = false; st.sent = []; st.log = []
})

describe('sendMail', () => {
  it('sends and logs it', async () => {
    expect(await sendMail({ kind: 'order_customer', to: 'c@y.com', subject: 'Order', text: 't', from: 'box@x.com' })).toBe('sent')
    expect(st.log).toEqual([{ kind: 'order_customer', recipient: 'c@y.com', subject: 'Order', from_address: 'box@x.com', status: 'sent', error: null }])
  })

  it('a refused From goes again from the mailbox, replies still to the asked-for address', async () => {
    st.refused.add('sales@x.com')
    expect(await sendMail({ kind: 'order_customer', to: 'c@y.com', subject: 'Order', text: 't', from: 'sales@x.com' })).toBe('sent_fallback')
    expect(st.sent).toEqual([expect.objectContaining({ from: 'box@x.com', to: 'c@y.com', replyTo: 'sales@x.com' })])
    expect(st.log[0]).toMatchObject({ status: 'sent_fallback', from_address: 'box@x.com' })
    expect(String(st.log[0].error)).toMatch(/^From sales@x.com refused/)
  })

  it('keeps an explicit Reply-To on the fallback', async () => {
    st.refused.add('sales@x.com')
    await sendMail({ to: 'rep@x.com', subject: 'New order', text: 't', from: 'sales@x.com', replyTo: 'buyer@y.com' })
    expect(st.sent[0].replyTo).toBe('buyer@y.com')
  })

  it('logs and still throws when nothing could be sent', async () => {
    st.down = true
    await expect(sendMail({ kind: 'low_stock', to: 'a@x.com', subject: 'Low', text: 't' })).rejects.toThrow(/ETIMEDOUT/)
    expect(st.log[0]).toMatchObject({ kind: 'low_stock', status: 'failed', from_address: 'box@x.com' })
  })

  it('does not retry when the refused From is already the mailbox', async () => {
    st.refused.add('box@x.com')
    await expect(sendMail({ to: 'a@x.com', subject: 's', text: 't' })).rejects.toThrow(/Sender address rejected/)
    expect(st.log).toHaveLength(1)
    expect(st.log[0]).toMatchObject({ status: 'failed' })
  })
})

describe('isUndeliverableEmail', () => {
  it('reserved test domains and TLDs, not real addresses', () => {
    expect(isUndeliverableEmail('e2etest-buyer-1796837035172@example.com')).toBe(true)
    expect(isUndeliverableEmail('A@Mail.Example.ORG')).toBe(true)
    expect(isUndeliverableEmail('a@shop.test')).toBe(true)
    expect(isUndeliverableEmail('a@x.invalid')).toBe(true)
    expect(isUndeliverableEmail('no-at-sign')).toBe(true)
    expect(isUndeliverableEmail(null)).toBe(true)
    expect(isUndeliverableEmail('buyer@gmail.com')).toBe(false)
    expect(isUndeliverableEmail('pat@myexample.com')).toBe(false)
    expect(isUndeliverableEmail('pat@example.co')).toBe(false)
  })
})

describe('isSenderRejected', () => {
  it('recognises Titan and generic 553 sender refusals, not other errors', () => {
    expect(isSenderRejected({ responseCode: 553, response: '553 5.7.1 <a@x.com>: Sender address rejected: not owned by user b@x.com' })).toBe(true)
    expect(isSenderRejected(new Error('550 5.1.1 recipient unknown'))).toBe(false)
    expect(isSenderRejected(new Error('connect ETIMEDOUT'))).toBe(false)
  })
})

describe('isRecipientRejected (a permanent bounce)', () => {
  it('the address does not exist: yes', () => {
    expect(isRecipientRejected(Object.assign(new Error("Can't send mail - all recipients were rejected: 550 5.4.6 ... 'Mailbox does not exist' within the last 30 days."), { responseCode: 550 }))).toBe(true)
    expect(isRecipientRejected('550 5.1.1 <x@y.com>: Recipient address rejected: User unknown')).toBe(true)
  })
  it('temporary refusals, timeouts and the From being refused: no', () => {
    expect(isRecipientRejected(Object.assign(new Error("Can't send mail - all recipients were rejected: 450 4.2.0 greylisted"), { responseCode: 450 }))).toBe(false)
    expect(isRecipientRejected("Can't send mail - all recipients were rejected: 452 4.2.2 Mailbox full")).toBe(false)
    expect(isRecipientRejected(Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' }))).toBe(false)
    expect(isRecipientRejected(Object.assign(new Error("Can't send mail - all recipients were rejected: 553 5.7.1 <a@b.com>: Sender address rejected: not owned by user"), { responseCode: 553 }))).toBe(false)
  })
})
