// "Send invite" on /admin/customers (app/admin/api/customers/invite). Pure parts:
// the set-password link and the email text.
//
// The link is /reset-password?token_hash=…&type=recovery. That page verifies it
// with verifyOtp, which needs nothing stored in the browser (no PKCE verifier),
// so it opens on any device: phone, webmail tab, in-app browser. The same
// reason lib/auth-client.ts getRecoveryClient exists for "Forgot password".
// The token comes from auth.admin.generateLink({ type: 'recovery' }), which
// does NOT send Supabase's own email; we send ours (lib/email.ts).
import { greetingName } from '@/lib/order-emails'

export const INVITE_REPEAT_MINUTES = 10

export function inviteLink(origin: string, hashedToken: string): string {
  return `${origin.replace(/\/$/, '')}/reset-password?token_hash=${encodeURIComponent(hashedToken)}&type=recovery`
}

/**
 * 'created': we just made their account. 'existing': they already had one, so
 * this is a plain "set or reset your password" email.
 */
export function inviteEmail(args: {
  mode: 'created' | 'existing'
  name: string | null
  tierLabel: string | null
  link: string
}): { subject: string; text: string } {
  const hi = `Hi ${greetingName(args.name)},\n\n`
  const tier = args.tierLabel ? `Your account is set up with ${args.tierLabel} pricing, so you'll see your prices once you sign in.\n\n` : ''
  const sign = `\nThis link works once and expires after a short time. If it has expired, use "Forgot password" on the sign-in page at https://lyusa.app/login.\n\n` +
    `If you weren't expecting this email, you can ignore it; nothing changes until the link is used.\n\n— L & Y USA`
  if (args.mode === 'created') {
    return {
      subject: 'Your L & Y USA wholesale account is ready',
      text:
        hi +
        `We've set up an account for you on the L & Y USA wholesale catalog (lyusa.app), so you can browse, see your pricing and send orders online.\n\n` +
        tier +
        `Choose your password here to get started:\n${args.link}\n` +
        sign,
    }
  }
  return {
    subject: 'Set your password for the L & Y USA catalog',
    text:
      hi +
      `You already have an account on the L & Y USA wholesale catalog (lyusa.app). Use this link to set a new password and sign in:\n${args.link}\n\n` +
      tier +
      sign.replace(/^\n/, ''),
  }
}
