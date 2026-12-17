import type { ReserveOptions, RequestContext } from '@akariworks/reserve'

export type Settings = Pick<ReserveOptions, 'clock' | 'plugins' | 'policies' | 'definitions' | 'rules'> &
  Pick<RequestContext, 'timezone' | 'providers' | 'offering'> & { actor: string }
export type JournalContext = Settings & Pick<ReserveOptions, 'outbox' | 'transitionPolicies'> & { scope: string }
