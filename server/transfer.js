// Compare committed rows, independently of the inspector's "locked" status overlay.
// The outbox lab only inserts and updates rows. Each table has one immutable key.
const keys = { orders: 'id', jobs: 'id', messages: 'seq', reservations: 'job_id' }

export function changesBetween(before, after) {
  const changes = []
  for (const [table, rows] of Object.entries(after)) {
    const key = keys[table]
    const priorRows = new Map(before[table]?.map((r) => [r[key], r]))
    for (const row of rows) {
      const previous = priorRows.get(row[key])
      const fields = Object.keys(row).filter((k) => !previous || row[k] !== previous[k])
      if (fields.length) changes.push({ table, key, id: row[key], previous, row, fields })
    }
  }
  return changes
}

// A frame ends at a meaningful boundary (e.g. broker acceptance or worker commit).
// Inspector reads happen on a separate connection and never enter the actor's trace.
export async function capture(s, { from, to, action, payload, notice }) {
  const snapshot = await s.lab.snapshot(s)
  const previous = s.lastSnapshot
  const locks = []
  const priorOwners = new Map(previous?.tables.Jobs.map((j) => [j.id, j.worker]))
  for (const job of snapshot.tables.Jobs) {
    const prior = priorOwners.get(job.id) ?? null
    if (prior !== job.worker) locks.push({ id: job.id, before: prior, after: job.worker })
  }
  const last = s.frames.at(-1)
  // The final handoff shares the step's tables. Retain the intermediate views
  // so that the inspector agrees with the animated query, even mid-step.
  if (last) last.tables = previous.tables
  const start = last?.end ?? 0
  const end = s.trace.length
  const changes = changesBetween(previous?.committed ?? {}, snapshot.committed)
  s.frames.push({
    from,
    to,
    action,
    payload,
    notice,
    start,
    end,
    changes,
    locks,
    stats: snapshot.stats,
    workers: snapshot.workers,
  })
  s.lastSnapshot = snapshot
}
