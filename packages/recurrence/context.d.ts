import type { ReserveOptions, RequestContext } from '@akariworks/reserve'

export type Settings = Pick<ReserveOptions, 'clock' | 'plugins' | 'policies' | 'definitions' | 'settings' | 'constraints' | 'observe'> &
  Pick<RequestContext, 'timezone' | 'providers' | 'offering'> & { actor: string; requestPolicies?: RequestContext['policies'] }
export type JournalContext = Settings & Pick<ReserveOptions, 'outbox'> & { scope: string }
