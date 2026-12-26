// Split by end point, in one snapshot. Valid JS epoch milliseconds keep
// high-low and to+day well within bigint even at the Temporal boundaries.
export function bounded(sql) {
  if (!sql.startsWith('SELECT resource, low, high, units, expires FROM reserve_core.allocations'))
    return sql
  if (!sql.includes('high>$3 AND low<$4')) throw Error('Review reader before testing this revision')
  return (
    sql +
    ' AND high<$4::bigint+86400000 UNION ALL ' +
    sql +
    ' AND high>=$4::bigint+86400000 AND high-low>86400000'
  )
}
