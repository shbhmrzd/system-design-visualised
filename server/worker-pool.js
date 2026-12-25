// Each slot corresponds to one lab-owned PostgreSQL connection. The row ID
// comes from the SELECT ... FOR UPDATE result, never from a browser PID.
const names = ['Worker 1', 'Worker 2', 'Worker 3']

export function workerSnapshot(s) {
  return (s.slots ? [...s.slots.keys()] : names).map((name) => {
    const job = s.locks.get(name)
    const lost = s.offline.get(name)
    return {
      name,
      pid: s.clients.get(name)?.processID ?? null,
      phase: lost ? 'Offline' : job?.published ? 'Published' : job ? 'Processing' : 'Idle',
      jobId: job?.id ?? null,
      orderId: job?.order_id ?? null,
      released: lost?.id ?? null,
    }
  })
}

// Schedule one transaction boundary at a time. On an interruption we discard
// only the future script and plan from the surviving sessions and durable rows.
// Predictions are checked against the row PostgreSQL actually returns.
export function planPool(
  { jobs, held = new Map(), offline = new Map(), killed, warehouse = true },
  ops,
) {
  const steps = []
  const add = (title, detail, preview, active, execute) =>
    steps.push({ title, detail, preview, active, execute })
  const running = new Map(held)
  const alive = names.filter((name) => !offline.has(name) && name !== killed)
  if (killed) {
    const lost = running.get(killed)
    running.delete(killed)
    add(
      `${killed} crashed · job ${lost.id} unlocked`,
      `PostgreSQL rolled back ${killed}’s open transaction. ` +
        (lost.published
          ? 'The broker already saved the message. Another delivery can create a duplicate.'
          : 'The worker had not published yet. The original job is ready for another worker.') +
        (running.size ? ' Other workers kept their locks.' : ''),
      'Terminate the selected worker’s PostgreSQL session.',
      [2],
      (s) => ops.disconnect(s, killed),
    )
  }
  // A supervisor replaces one slot if the entire pool has gone offline.
  const replacement = alive.length === 0 ? names[0] : null
  if (replacement) alive.push(replacement)

  const taken = new Set([...running.values()].map((j) => j.id))
  const waiting = jobs
    .filter((j) => !taken.has(j.id) && ['pending', 'retry'].includes(j.status))
    .sort((a, b) => a.available_at - b.available_at || a.id - b.id)
  const recovering = !!killed
  let restart = !!replacement
  while (waiting.length || running.size) {
    const idle = alive.find((name) => !running.has(name))
    if (waiting.length && idle) {
      const job = waiting.shift()
      const starting = restart
      restart = false
      const reclaimed = killed && held.get(killed).id === job.id
      const action = reclaimed ? 'reclaims' : 'locks'
      add(
        `${idle} ${action} job ${job.id}`,
        (starting
          ? 'All workers were offline, so the supervisor opened a replacement session. '
          : '') +
          `${idle} selected order #${job.order_id} and locked jobs.id = ${job.id}. ` +
          (reclaimed
            ? 'The previous transaction released this row without marking it sent.'
            : 'SKIP LOCKED leaves rows owned by other sessions alone.'),
        (starting ? 'A replacement worker will start. ' : '') +
          `${idle} will poll for work. Watch which row it locks.`,
        [1, 2],
        async (s) => {
          s.time = Math.max(s.time, job.available_at)
          await ops.take(s, idle, job.id)
        },
      )
      running.set(idle, job)
      continue
    }
    // When all survivors are busy, finish one before trying to reclaim a row.
    const [worker, job] = running.entries().next().value
    if (!job.published) {
      add(
        `${worker} published job ${job.id}`,
        `The broker accepted order #${job.order_id}. ${worker} still holds the lock. Kill it now to see how a second delivery can reach the broker.`,
        `${worker} will publish job ${job.id} while its transaction stays open.`,
        [2, 3],
        (s) => ops.send(s, worker),
      )
    }
    add(
      `${worker} committed job ${job.id}`,
      `${worker} marked job ${job.id} sent and released its row lock. That session can now claim another job.`,
      `${worker} will commit job ${job.id} and become available.`,
      [1, 2],
      (s) => ops.finish(s, worker),
    )
    running.delete(worker)
  }
  if (warehouse) {
    add(
      'The warehouse processed the deliveries',
      'The warehouse reserves one pair per order.created job. A repeated job ID affects zero rows. Compare Messages with Reservations.',
      'The warehouse will process each delivery. Count the distinct reservations.',
      [3, 4],
      ops.reserve,
    )
  }
  steps.at(-1).takeaway =
    (recovering ? 'The pool recovered every runnable job. ' : 'All workers finished. ') +
    (warehouse
      ? 'The unique job ID prevents an extra reservation even if the broker received a duplicate.'
      : 'Compare job IDs in Messages to check for duplicate deliveries.')
  return steps
}
