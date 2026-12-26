export const instantPattern =
  /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u

export function canonicalInstant(value: string) {
  const utc = new Date(value).toJSON()
  if (utc === value) return utc
  // Date.parse rolls February 31 into March. Check the local day before applying the offset.
  const day = value.slice(0, 10)
  if (new Date(day).toJSON()?.slice(0, 10) !== day) return null
  // The normalized value must still have a four-digit year when read back.
  return utc?.[4] === '-' ? utc : null
}
