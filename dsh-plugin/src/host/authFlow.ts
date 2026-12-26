import type { AuthorizationSession } from '@deepseek-ai/dsh-authorization'
import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { ACCOUNT_CREDENTIAL_KEY, type InfiniteReaderClient } from './client.ts'

/** Register the native DSH authorization flow for connecting an Infinite Reader cloud account. */
export function registerAccountAuthFlow(ctx: Context, client: InfiniteReaderClient): () => void {
  return ctx.authorization.registerFlow({
    key: ACCOUNT_CREDENTIAL_KEY,
    label: `Infinite Reader (${client.config.baseUrl})`,
    methods: [
      { id: 'email-otp', label: 'Sign in with email verification code' },
      { id: 'access-token', label: 'Paste an access token' },
    ],
    async run(session: AuthorizationSession) {
      if (session.method === 'access-token') {
        const token = await session.prompt({
          kind: 'secret',
          message: `Paste a Bearer access token for ${client.config.baseUrl}`,
        })
        await client.verifyTokenAndSave(token, session.signal)
        return
      }

      const providers = await client.fetchProviders(session.signal)
      if (!providers.email) {
        throw new HarnessError('Email sign-in is disabled on this Infinite Reader server.', 'EMAIL_SIGN_IN_DISABLED')
      }
      session.notify({
        message: `By signing in, you agree to the Infinite Reader Terms of Use (${providers.termsVersion}):`,
        url: `${client.config.baseUrl}/terms`,
      })
      const choice = await session.prompt({
        kind: 'select',
        message: `Accept Terms of Use version ${providers.termsVersion}?`,
        options: [
          { id: 'accept', label: 'Accept Terms of Use' },
          { id: 'decline', label: 'Decline' },
        ],
      })
      if (choice !== 'accept') {
        throw new HarnessError('Terms of Use were not accepted.', 'TERMS_DECLINED')
      }
      const email = (await session.prompt({
        kind: 'text',
        message: 'Enter your Infinite Reader account email',
      })).trim()
      if (!email) {
        throw new HarnessError('Email address is required.', 'INVALID_EMAIL')
      }
      await client.requestEmailCode(email, session.signal)
      const code = (await session.prompt({
        kind: 'text',
        message: `Enter the 6-digit verification code sent to ${email}`,
      })).trim()
      await client.verifyEmailCodeAndSave(
        { email, code, termsVersion: providers.termsVersion, accepted: true },
        session.signal,
      )
    },
  })
}
