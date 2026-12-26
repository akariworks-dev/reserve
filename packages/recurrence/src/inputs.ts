export const seriesIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u
export const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/u

export function validIndex(index: number, fromIndex = 0) {
  return Number.isInteger(index) && index >= fromIndex && index < 100
}

export function validRevision(value: number) {
  return Number.isSafeInteger(value) && value > 0
}
