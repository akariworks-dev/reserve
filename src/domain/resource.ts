function idList(value: unknown): string[] {
  return (Array.isArray(value) ? value : []).flatMap((v) => {
    const id = v && typeof v === 'object' ? v.id : v
    return typeof id === 'string' || typeof id === 'number' ? [String(id)] : []
  })
}

/** True when the resource lists no services at all, or lists this one. */
export function resourceOffersService(
  resource: null | Record<string, unknown> | undefined,
  serviceId: number | string,
  required?: unknown,
  resourceId?: number | string,
): boolean {
  const offered = idList(resource?.services)
  return (
    offered.length === 0 ||
    offered.includes(String(serviceId)) ||
    idList(required).includes(String(resourceId))
  )
}
