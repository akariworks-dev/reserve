export async function seedHistory(pool, { scope, claims, staff, first, days }) {
  // Synthetic index history. Every other day is busy at noon, starting on day two.
  await pool.query(`WITH inserted AS (
    INSERT INTO reserve_core.claims(scope,ref,revision,body)
    SELECT $1::text, g::text, 1, '{"actor":"fixture","status":"confirmed"}'::jsonb
    FROM generate_series(0,$2::int-1) g RETURNING scope,ref
  ), slots AS (
    SELECT scope,ref,'staff'||(ref::int % $3::int) AS staff,
      $4::bigint + (1 - 2 * (ref::int / $3::int - $5::int)) * 86400000::bigint AS ms FROM inserted
  ) INSERT INTO reserve_core.allocations(scope,claim,resource,low,high,units)
    SELECT scope,ref,staff,ms,ms+3600000,1 FROM slots`,
    [scope, claims, staff, first + 3 * 3600000, Math.floor(days / 2)])
  await pool.query('ANALYZE reserve_core.allocations')
}
