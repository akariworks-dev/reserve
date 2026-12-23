import type { Reader } from '@akariworks/reserve/storage'
import type { SeriesApi } from '@akariworks/reserve-contracts/series'
import type { Settings } from './context.js'
import { previewAvailability as preview } from './recurrence-availability.js'

export { previewSeries } from './recurrence-preview.js'
export type PreviewContext = Settings & { storage: Reader }

export const previewAvailability: (
  context: PreviewContext,
  input: Parameters<SeriesApi['preview']>[0],
) => ReturnType<SeriesApi['preview']> = preview
