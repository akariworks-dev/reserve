/**
 * Camel-cases a hyphenated/plain status for use in an i18n key suffix.
 *
 * Examples:
 *   'pending'   → 'Pending'
 *   'no-show'   → 'NoShow'
 */
function camelCaseStatus(status: string): string {
  return status.charAt(0).toUpperCase() + status.slice(1).replace(/-./g, (m) => m[1].toUpperCase())
}

/**
 * Convert a status string to its i18n translation key.
 * Handles hyphenated statuses by converting to camelCase.
 *
 * Examples:
 *   'pending'   → 'reservation:statusPending'
 *   'no-show'   → 'reservation:statusNoShow'
 */
export function statusToI18nKey(status: string): string {
  return `reservation:status${camelCaseStatus(status)}`
}
