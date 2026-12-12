import type { StatusMachineConfig } from '../types.js'

export function isBlockingStatus(status: string, statusMachine: StatusMachineConfig): boolean {
  return statusMachine.blockingStatuses.includes(status)
}

export function validateTransition(
  fromStatus: string,
  toStatus: string,
  statusMachine: StatusMachineConfig,
): { reason?: string; valid: boolean } {
  const allowed = statusMachine.transitions[fromStatus]
  if (!allowed) {
    return { reason: `Unknown status: ${fromStatus}`, valid: false }
  }
  if (!allowed.includes(toStatus)) {
    return {
      reason: `Cannot transition from "${fromStatus}" to "${toStatus}"`,
      valid: false,
    }
  }
  return { valid: true }
}
