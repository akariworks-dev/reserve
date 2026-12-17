// Server-side quote. All amounts use the currency of the checkout.
export function snapshot({ total, deposit = total, version, noticeMinutes, lateRefundBps }) {
  if (
    ![total, deposit, noticeMinutes, lateRefundBps].every(Number.isSafeInteger) ||
    deposit < 1 ||
    deposit > total ||
    noticeMinutes < 0 ||
    lateRefundBps < 0 ||
    lateRefundBps > 10000 ||
    typeof version !== 'string' ||
    !version.trim()
  )
    throw Error('Invalid policy')
  return { total, deposit, version, noticeMinutes, lateRefundBps }
}

export function cancellationTarget(policy, start, cancelled) {
  if (![start, cancelled].every(Number.isSafeInteger)) throw Error('Invalid instant')
  const { deposit, noticeMinutes, lateRefundBps } = snapshot(policy)
  if (BigInt(start) - BigInt(cancelled) >= BigInt(noticeMinutes) * 60000n) return deposit
  return Number((BigInt(deposit) * BigInt(lateRefundBps)) / 10000n)
}
