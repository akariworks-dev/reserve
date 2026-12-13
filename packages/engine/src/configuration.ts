import { id, ReservationError } from '@akariworks/reserve-contracts'

export class ConfigurationError extends ReservationError {
  constructor(
    code: string,
    readonly path: string,
  ) {
    super(code)
    this.message = `${path}: ${code}`
  }
}

export function setting(valid: boolean, path: string, code = 'invalid_input') {
  if (!valid) throw new ConfigurationError(code, path)
}

export function configurationFields<T extends object>(
  value: T,
  path: string,
  keys: readonly (keyof T)[],
) {
  setting(
    !!value &&
      typeof value === 'object' &&
      (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null),
    path || 'config',
  )
  for (const key of Object.keys(value)) {
    setting(keys.includes(key as keyof T), path ? path + '.' + key : key, 'unknown_field')
  }
}

export function configurationId(value: unknown, path: string) {
  try {
    return id(value)
  } catch {
    throw new ConfigurationError('invalid_input', path)
  }
}
