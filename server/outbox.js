const ddl = `CREATE TABLE orders (
  id int PRIMARY KEY,
  state text NOT NULL
);

CREATE TABLE jobs (
  id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id int NOT NULL REFERENCES orders,
  event_type text NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','retry','sent','dead')),
  attempts int NOT NULL DEFAULT 0,
  available_at int NOT NULL DEFAULT 0,
  last_error text
);

CREATE INDEX ready_jobs ON jobs (available_at, id)
  WHERE status IN ('pending','retry');

-- A stand-in for a broker, written on a separate connection.
CREATE TABLE messages (
  seq int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_id int NOT NULL,
  event_type text NOT NULL,
  order_id int NOT NULL,
  worker text NOT NULL
);`

const write = `WITH saved AS (
  INSERT INTO orders (id, state) VALUES
    (1042, 'created'), (1043, 'paid'), (1044, 'shipped')
  RETURNING id, state
)
INSERT INTO jobs (order_id, event_type)
SELECT id, 'order.' || state FROM saved ORDER BY id
RETURNING *;`

const claim = `SELECT * FROM jobs
WHERE status IN ('pending','retry')
  AND available_at <= $1
ORDER BY available_at, id
LIMIT 1
FOR UPDATE SKIP LOCKED;`

const publish = `INSERT INTO messages (job_id, event_type, order_id, worker)
VALUES ($1, $2, $3, $4) RETURNING *;`

const ack = `UPDATE jobs SET status = 'sent',
  attempts = attempts + 1, last_error = NULL
WHERE id = $1 RETURNING *;`

const fail = `UPDATE jobs
SET attempts = attempts + 1,
    status = CASE WHEN attempts + 1 >= 3 THEN 'dead'
                  ELSE 'retry' END,
    available_at = $2 + (1 << attempts),
    last_error = 'Broker rejected event'
WHERE id = $1 RETURNING *;`

async function take(s, worker) {
  await s.query(worker, 'BEGIN;')
  const [job] = await s.query(worker, claim, [s.time])
  if (!job) throw new Error('Expected a runnable job')
  s.locks.set(worker, job)
}
async function send(s, worker) {
  const job = s.locks.get(worker)
  await s.query('Broker', publish, [job.id, job.event_type, job.order_id, worker])
}
async function finish(s, worker, failed = false) {
  const { id } = s.locks.get(worker)
  await s.query(worker, failed ? fail : ack, failed ? [id, s.time] : [id])
  await s.query(worker, 'COMMIT;')
  s.locks.delete(worker)
}

function plan(mode) {
  const rollback = mode === 'rollback'
  const steps = []
  const add = (title, detail, active, execute) => steps.push({ title, detail, active, execute })
  add(
    rollback ? 'Transaction rolled back' : 'Orders and jobs committed',
    rollback
      ? 'An error before commit removes both the orders and the jobs.'
      : 'The order service writes three orders and their outbox events in one transaction.',
    [0, 1],
    async (s) => {
      await s.query('Order service', 'BEGIN;')
      await s.query('Order service', write)
      await s.query('Order service', rollback ? 'ROLLBACK;' : 'COMMIT;')
    },
  )
  if (rollback) {
    add(
      'No events to publish',
      'The worker sees an empty queue. No message escapes the failed transaction.',
      [1, 2],
      async (s) => {
        await s.query('Worker 1', claim, [0])
      },
    )
    return steps
  }
  add(
    'Worker 1 locks job 1',
    'The transaction stays open. Other readers still see pending, but another worker cannot claim this row.',
    [1, 2],
    (s) => take(s, 'Worker 1'),
  )
  if (mode === 'contention') {
    add(
      'Worker 2 waits behind job 1',
      'Without SKIP LOCKED, Worker 2 waits for the first row even though two others are free. A 350 ms lock timeout stops the query.',
      [1, 2],
      async (s) => {
        const worker = 'Worker 2'
        await s.query(worker, 'BEGIN;')
        await s.query(worker, "SET LOCAL lock_timeout = '350ms';")
        const blocking = claim.replace(' SKIP LOCKED', '')
        try {
          await s.query(worker, blocking, [s.time])
          throw new Error('Expected a lock timeout')
        } catch (error) {
          if (error.code !== '55P03') throw error
          s.trace.push({
            actor: worker,
            sql: blocking,
            params: [s.time],
            command: error.code,
            error: error.message,
          })
        } finally {
          await s.query(worker, 'ROLLBACK;')
        }
      },
    )
  }
  add(
    'Workers 2 and 3 skip locked rows',
    'The same query on two other connections immediately returns jobs 2 and 3. Each worker holds a different row lock.',
    [1, 2],
    async (s) => {
      await take(s, 'Worker 2')
      await take(s, 'Worker 3')
    },
  )
  add(
    'Jobs 2 and 3 delivered',
    'Each worker publishes first, then marks its row sent and commits. Job 1 is still locked.',
    [2, 3],
    async (s) => {
      for (const worker of ['Worker 2', 'Worker 3']) {
        await send(s, worker)
        await finish(s, worker)
      }
    },
  )
  if (mode === 'duplicate' || mode === 'crash') {
    if (mode === 'duplicate')
      add(
        'Published but unacknowledged',
        'The broker has a durable message for job 1. Its outbox transaction is still open.',
        [2, 3],
        (s) => send(s, 'Worker 1'),
      )
    add(
      'Worker 1 crashes',
      'Postgres terminates the session, rolls back its transaction and releases the lock. Committed broker writes survive.',
      [2],
      async (s) => {
        await s.crash('Worker 1')
        s.locks.delete('Worker 1')
      },
    )
    add(
      'Worker 2 reclaims job 1',
      'No lease has to expire. The original row is immediately eligible again.',
      [1, 2],
      (s) => take(s, 'Worker 2'),
    )
  }
  if (mode === 'retry' || mode === 'dead') {
    const attempts = mode === 'dead' ? 3 : 2
    for (let i = 0; i < attempts; i++) {
      const delay = 2 ** i
      if (i === 2) {
        add(
          'Job 1 is dead-lettered',
          'After three rejections, the job remains available for investigation. The claim query now skips it.',
          [1, 2],
          async (s) => {
            await finish(s, 'Worker 1', true)
            await s.query('Worker 2', claim, [100])
          },
        )
        return steps
      }
      add(
        `Delivery failed · retry in ${delay}s`,
        'The broker rejects job 1. The worker records the failure and commits. An immediate poll returns no rows.',
        [1, 2, 3],
        async (s) => {
          await finish(s, 'Worker 1', true)
          await s.query('Worker 2', claim, [s.time])
        },
      )
      add(
        `Lab clock advances ${delay}s`,
        'The backoff has elapsed. Job 1 is eligible and Worker 1 locks it again.',
        [1, 2],
        async (s) => {
          s.time += delay
          await take(s, 'Worker 1')
        },
      )
    }
  }
  const last = ['duplicate', 'crash'].includes(mode) ? 'Worker 2' : 'Worker 1'
  add(
    mode === 'duplicate' ? 'Job 1 delivered twice' : 'All jobs delivered',
    mode === 'duplicate'
      ? 'Four messages for three jobs. Consumers need to deduplicate by job ID to avoid repeating a side effect.'
      : 'The last worker publishes job 1 and commits. Compare the message sequence with the job IDs to see delivery order.',
    [2, 3],
    async (s) => {
      await send(s, last)
      await finish(s, last)
    },
  )
  return steps
}

export const outbox = {
  ddl,
  plan,
  scenarios: {
    happy: 'Happy path',
    contention: 'Lock contention',
    retry: 'Retry with backoff',
    dead: 'Permanent failure',
    crash: 'Worker crash',
    duplicate: 'Crash after publish',
    rollback: 'Transaction rollback',
  },
  async snapshot(s) {
    const jobs = await s.read('SELECT * FROM jobs ORDER BY id')
    const owners = new Map([...s.locks].map(([worker, job]) => [job.id, worker]))
    const messages = await s.read('SELECT * FROM messages ORDER BY seq')
    const orders = await s.read('SELECT * FROM orders ORDER BY id')
    return {
      tables: {
        Jobs: jobs.map((j) => ({
          id: j.id,
          event_type: j.event_type,
          status: owners.has(j.id) ? 'locked' : j.status,
          attempts: j.attempts,
          worker: owners.get(j.id) ?? null,
          next_retry: j.status === 'retry' ? `t+${j.available_at}s` : null,
          order_id: j.order_id,
          last_error: j.last_error,
        })),
        Messages: messages,
        Orders: orders,
      },
      stats: [
        `${orders.length} orders`,
        `${jobs.filter((j) => ['pending', 'retry'].includes(j.status)).length} outstanding`,
        `${owners.size} locked`,
        `${messages.length} received`,
      ],
    }
  },
}
