-- Run after one isolated direct-match soak with RESERVE_QUEUES set.
-- Include the warm-up in scopes. A successful check returns zero rows.
WITH sizes AS (
  SELECT 'scopes' AS item, count(DISTINCT scope) AS actual, :scopes AS expected FROM reserve_waitlist.entries
  UNION ALL SELECT 'entries', count(*), :scopes * 16 FROM reserve_waitlist.entries
  UNION ALL SELECT 'queues', count(DISTINCT (scope, queue)), :scopes * :queues FROM reserve_waitlist.entries
  UNION ALL SELECT 'claims', count(*), :scopes * :queues FROM reserve_core.claims
  UNION ALL SELECT 'allocations', count(*), :scopes * :queues FROM reserve_core.allocations
  UNION ALL SELECT 'events', count(*), :scopes * :queues * 2 FROM reserve_core.events
  UNION ALL SELECT 'outbox', count(*), :scopes * (16 + 2 * :queues) FROM reserve_waitlist.outbox
  UNION ALL SELECT 'receipts', count(*), :scopes * (16 + 2 * :queues) FROM reserve_waitlist.commands
), winners AS (
  SELECT *, max(priority) OVER (PARTITION BY scope, queue) AS highest,
    count(*) OVER (PARTITION BY scope, queue) AS contenders
  FROM reserve_waitlist.entries
), accepted AS (
  SELECT scope, entry_id, owner_id, state, state->'booking'->>'id' AS ref
  FROM winners WHERE state->>'status' = 'accepted'
), checks AS (
  SELECT 'priority or final status' AS item, count(*) AS failures FROM winners
  WHERE contenders <> 16 / :queues OR hold IS NOT NULL OR
    state->>'status' IS DISTINCT FROM CASE WHEN priority = highest THEN 'accepted' ELSE 'waiting' END
  UNION ALL
  SELECT 'acceptance receipt', count(*) FROM accepted a
  WHERE NOT EXISTS (SELECT FROM reserve_waitlist.commands c WHERE c.scope=a.scope
    AND c.actor=a.owner_id AND c.command_key LIKE 'accept-%' AND c.receipt=a.state)
  UNION ALL
  SELECT 'claim or allocation', count(*) FROM accepted a
  LEFT JOIN reserve_core.claims c ON c.scope=a.scope AND c.ref=a.ref
  LEFT JOIN reserve_core.allocations l ON l.scope=a.scope AND l.claim=a.ref
  WHERE (c.body->>'actor'=a.owner_id AND c.revision=2 AND c.body->>'status'='pending'
    AND c.body->'plan'=a.state->'plan' AND l.resource=c.body#>>'{lines,0,resource}' AND l.units=1
    AND l.low=(c.body#>>'{lines,0,blockedStart}')::bigint AND l.high=(c.body#>>'{lines,0,blockedEnd}')::bigint
    AND l.expires=(c.body->>'expiresAt')::bigint AND l.expires=(a.state#>>'{booking,expiresAt}')::bigint) IS NOT TRUE
  UNION ALL
  SELECT 'duplicate resource', count(*) FROM (
    SELECT FROM reserve_core.allocations GROUP BY scope, resource HAVING count(*) > 1
  ) duplicates
  UNION ALL
  SELECT 'missing core event', count(*) FROM accepted a CROSS JOIN (VALUES (1,'hold'),(2,'convert')) v(rev,action)
  WHERE NOT EXISTS (SELECT FROM reserve_core.events e WHERE e.scope=a.scope AND e.claim=a.ref
    AND e.revision=v.rev AND e.body->>'action'=v.action)
  UNION ALL
  SELECT 'missing waitlist event', count(*) FROM winners w
  CROSS JOIN (VALUES (1,'waiting'),(2,'offered'),(3,'accepted')) v(rev,status)
  WHERE (v.rev=1 OR priority=highest) AND NOT EXISTS (SELECT FROM reserve_waitlist.outbox o
    WHERE o.scope=w.scope AND o.entry_id=w.entry_id AND o.revision=v.rev AND o.status=v.status)
)
SELECT * FROM sizes WHERE actual <> expected
UNION ALL SELECT item, failures, 0 FROM checks WHERE failures > 0;
