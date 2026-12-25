import { capture } from './transfer.js'
import { planPool, workerSnapshot } from './worker-pool.js'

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
);

-- The warehouse owns this table. It uses the event ID to ignore redelivery.
CREATE TABLE reservations (
  job_id int PRIMARY KEY,
  order_id int NOT NULL,
  item text NOT NULL,
  pairs int NOT NULL
);`

const write = (batch) => `WITH saved AS (
  INSERT INTO orders (id, state) VALUES
    (1042, 'created'), (1043, '${batch ? 'created' : 'paid'}'), (1044, '${batch ? 'created' : 'shipped'}')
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

const fail = (base) => `UPDATE jobs
SET attempts = attempts + 1,
    status = CASE WHEN attempts + 1 >= 3 THEN 'dead'
                  ELSE 'retry' END,
    available_at = $2 + (${base} << attempts),
    last_error = 'Broker rejected event'
WHERE id = $1 RETURNING *;`

async function take(s, worker, expectedId) {
  await s.query(worker, 'BEGIN;')
  const [job] = await s.query(worker, claim, [s.time])
  if (!job) throw new Error('Expected a runnable job')
  if (expectedId && job.id !== expectedId) throw new Error('Unexpected job selected by PostgreSQL')
  s.offline.delete(worker)
  s.locks.set(worker, { ...job, published: false })
  await capture(s, {
    from: 'PostgreSQL',
    to: worker,
    action: 'Claim',
    payload: { job_id: job.id, order_id: job.order_id, event_type: job.event_type },
  })
}
async function send(s, worker) {
  const job = s.locks.get(worker)
  const [message] = await s.query('Broker', publish, [job.id, job.event_type, job.order_id, worker])
  job.published = true
  await capture(s, {
    from: worker,
    to: 'Message broker',
    action: 'Publish',
    payload: {
      job_id: message.job_id,
      order_id: message.order_id,
      event_type: message.event_type,
      worker,
    },
  })
}
async function finish(s, worker, failed = false) {
  const { id, order_id, event_type } = s.locks.get(worker)
  if (failed) {
    await capture(s, {
      from: worker,
      to: 'Message broker',
      action: 'Rejected',
      payload: { job_id: id, order_id, event_type },
      notice:
        'The broker rejected this attempt before saving the message. The job is still locked until the worker records the failure.',
    })
  }
  const [updated] = await s.query(
    worker,
    failed ? fail(s.retryBase ?? 1) : ack,
    failed ? [id, s.time] : [id],
  )
  await s.query(worker, 'COMMIT;')
  s.locks.delete(worker)
  await capture(s, {
    from: worker,
    to: 'PostgreSQL',
    action: failed ? 'Record failure' : 'Mark sent',
    payload: { job_id: id, order_id, status: updated.status, attempts: updated.attempts },
    notice: failed ? 'The broker rejected the event. No message was saved.' : undefined,
  })
}

async function emptyPoll(s, worker, time) {
  const rows = await s.query(worker, claim, [time])
  await capture(s, {
    from: worker,
    to: 'PostgreSQL',
    action: 'Poll',
    payload: { lab_time: time, rows: rows.length },
    notice: 'The poll found no eligible job. No rows changed.',
  })
}

async function disconnect(s, actor) {
  const job = s.locks.get(actor)
  await s.crash(actor)
  s.locks.delete(actor)
  if (job) s.offline.set(actor, job)
  await capture(s, {
    from: actor,
    to: actor,
    action: 'Disconnect',
    payload: {
      order_id: job?.order_id ?? 1042,
      ...(job && { job_id: job.id }),
      session: 'terminated',
    },
    notice: job
      ? 'The open transaction rolled back. The worker released its row lock.'
      : 'Checkout stopped before publishing. Its committed rows survived.',
  })
}

// The warehouse consumes the order.created subscription in broker order.
// This example store sells one item, one pair per order.
async function reserve(s, after) {
  const events = await s.query(
    'Warehouse',
    after !== undefined
      ? `SELECT job_id, order_id FROM messages
WHERE event_type = 'order.created' AND seq > $1 ORDER BY seq LIMIT 1;`
      : `SELECT job_id, order_id FROM messages
WHERE event_type = 'order.created' ORDER BY seq;`,
    after !== undefined ? [after] : [],
  )
  if (!events.length) {
    await capture(s, {
      from: 'Warehouse',
      to: 'Message broker',
      action: 'Poll',
      payload: { event_type: 'order.created', rows: 0 },
      notice: 'No message arrived. The warehouse cannot reserve any stock.',
    })
  }
  for (const event of events) {
    const inserted = await s.query(
      'Warehouse',
      `INSERT INTO reservations (job_id, order_id, item, pairs)
VALUES ($1, $2, 'Running shoes', 1)
ON CONFLICT (job_id) DO NOTHING
RETURNING *;`,
      [event.job_id, event.order_id],
    )
    await capture(s, {
      from: 'Message broker',
      to: 'Warehouse',
      action: 'Deliver',
      payload: { ...event, event_type: 'order.created' },
      notice: inserted.length
        ? undefined
        : 'Duplicate job ID. ON CONFLICT skipped this insert and the first reservation remains.',
    })
  }
}

// The checkout comparison uses the same order and crash point on both paths.
// Node indices on the direct path are database, service, broker.
function checkout(withJob, add) {
  const service = 'Order service'
  add(
    'Checkout will save Maya’s order. Which records need to survive a crash?',
    withJob ? 'Order #1042 and job 1 committed together' : 'Order #1042 committed on its own',
    withJob
      ? 'Checkout saved Maya’s order and a job to send order.created. The shared order ID links the two rows. The broker has received nothing yet.'
      : 'Maya sees her confirmation. The next line of application code would publish order.created so the warehouse can reserve her shoes.',
    [0, 1],
    async (s) => {
      await s.query(service, 'BEGIN;')
      const [order] = await s.query(
        service,
        "INSERT INTO orders VALUES (1042, 'created') RETURNING *;",
      )
      if (withJob)
        await s.query(
          service,
          `INSERT INTO jobs (order_id, event_type)
VALUES (1042, 'order.created') RETURNING *;`,
        )
      await s.query(service, 'COMMIT;')
      await capture(s, {
        from: service,
        to: 'PostgreSQL',
        action: 'Write',
        payload: {
          order_id: order.id,
          state: order.state,
          ...(withJob && { event_type: 'order.created' }),
        },
      })
    },
  )
  add(
    'The order service will crash before publication. What can another process recover from PostgreSQL?',
    'Checkout crashes before publication',
    withJob
      ? 'The service connection is gone. Check Orders and Jobs. Both rows survived because the crash came after COMMIT.'
      : 'The order survived, but the service lost its in-memory plan to notify the warehouse. Check Orders and Messages.',
    [withJob ? 0 : 1],
    async (s) => disconnect(s, service),
  )
  if (!withJob) {
    add(
      'A replacement instance will check what survived. Can it tell whether an event still needs to be sent?',
      'The warehouse never hears about order #1042',
      'One order, zero jobs, zero messages. The restarted service cannot tell from the order alone whether it already sent the message. Sending every order again could duplicate other reservations.',
      [0, 1, 3],
      async (s) => {
        const [order] = await s.query(
          'Replacement service',
          'SELECT * FROM orders WHERE id = 1042;',
        )
        await capture(s, {
          from: 'PostgreSQL',
          to: 'Order service',
          action: 'Read',
          payload: { order_id: order.id, state: order.state },
          notice: 'The replacement service can read the purchase but has no delivery record.',
        })
        await reserve(s)
      },
      'Try the same crash with an outbox. Look for the extra row that gives a worker a safe place to resume.',
    )
    return
  }
  add(
    'A worker will look for work left by the failed service. Watch job 1 change from pending to locked.',
    'Worker 1 finds the pending event',
    'Worker 1 locks job 1 so no other worker can publish it at the same time. The row still says pending in PostgreSQL. The lock lasts until the worker commits or disconnects.',
    [1, 2],
    (s) => take(s, 'Worker 1'),
  )
  add(
    'Worker 1 will send the event to the broker. Will the job already say sent?',
    'The broker accepts order.created',
    'The broker saves a message with job ID 1 and order ID 1042 on its own connection. The worker still holds the lock. Look for one message even though job 1 is still open.',
    [2, 3],
    (s) => send(s, 'Worker 1'),
  )
  add(
    'Worker 1 will record the broker’s acknowledgment. What would happen if it crashed just before this write?',
    'Worker 1 marks the job sent',
    'The broker confirmed receipt, so Worker 1 commits the update and releases its lock. Other workers will skip this job. Sent means the broker accepted the event. No shoes have been reserved yet.',
    [1, 2],
    (s) => finish(s, 'Worker 1'),
  )
  add(
    'The warehouse will read the message. Follow job 1 and order #1042 into Reservations.',
    'The warehouse reserves one pair for Maya',
    'The warehouse reads order.created and inserts a reservation for order #1042. It saves job ID 1 as a unique key, so a repeat delivery cannot reserve a second pair.',
    [3, 4],
    reserve,
    'Checkout crashed, yet Maya got her reservation. The order and the work needed to notify the warehouse were committed together. Try Crash after publish to see why duplicate handling still matters.',
  )
}

export const operations = { take, send, finish, disconnect, reserve }
const warehouseModes = ['direct', 'recovery', 'duplicate', 'pool', 'live']

function plan(mode) {
  const rollback = mode === 'rollback'
  const steps = []
  const add = (preview, title, detail, active, execute, takeaway) =>
    steps.push({ preview, title, detail, active, execute, takeaway })
  if (mode === 'direct' || mode === 'recovery') {
    checkout(mode === 'recovery', add)
    return steps
  }
  add(
    rollback
      ? 'The order service will abort the checkout. Should any event escape?'
      : 'Checkout will write three orders and their events together. Follow order #1042 through job 1.',
    rollback ? 'Transaction rolled back' : 'Orders and jobs committed',
    rollback
      ? 'An error before commit removes both the orders and the jobs.'
      : 'Job 1 carries order.created for Maya’s order #1042. Two other orders let you see what the other workers do while her job is locked.',
    [0, 1],
    async (s) => {
      await s.query('Order service', 'BEGIN;')
      const jobs = await s.query('Order service', write(mode === 'pool'))
      await s.query('Order service', rollback ? 'ROLLBACK;' : 'COMMIT;')
      await capture(s, {
        from: 'Order service',
        to: 'PostgreSQL',
        action: rollback ? 'Rollback' : 'Write',
        payload: { order_ids: jobs.map((j) => j.order_id), events: jobs.map((j) => j.event_type) },
        notice: rollback
          ? 'ROLLBACK discarded all three orders and jobs. The INSERT returned rows, but none committed.'
          : undefined,
      })
    },
  )
  if (mode === 'pool') {
    const jobs = [1, 2, 3].map((id) => ({
      id,
      order_id: 1041 + id,
      status: 'pending',
      available_at: 0,
    }))
    return [...steps, ...planPool({ jobs }, operations)]
  }
  if (rollback) {
    add(
      'A worker will poll the queue. Compare its result with the rows returned by the earlier insert.',
      'No events to publish',
      'The worker sees an empty queue. No message escapes the failed transaction.',
      [1, 2],
      async (s) => {
        await emptyPoll(s, 'Worker 1', 0)
      },
      'Publishing before commit could have reserved shoes for a cancelled order. Rolling back both writes keeps that event out of the queue.',
    )
    return steps
  }
  add(
    'Worker 1 will claim the oldest ready job. Watch the worker column for job 1.',
    'Worker 1 locks job 1',
    'The transaction stays open. Other readers still see pending, but another worker cannot claim this row.',
    [1, 2],
    (s) => take(s, 'Worker 1'),
  )
  if (mode === 'contention') {
    add(
      'Worker 2 will try FOR UPDATE without SKIP LOCKED. Can it reach job 2?',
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
        await capture(s, {
          from: worker,
          to: 'PostgreSQL',
          action: 'Timeout',
          payload: { job_id: 1, lock_timeout: '350ms' },
          notice: 'The lock request timed out. Worker 1 still holds job 1.',
        })
      },
    )
  }
  add(
    'Two more workers will run the same query with SKIP LOCKED. Which rows can they claim?',
    'Workers 2 and 3 skip locked rows',
    'The same query on two other connections immediately returns jobs 2 and 3. Each worker holds a different row lock.',
    [1, 2],
    async (s) => {
      await take(s, 'Worker 2')
      await take(s, 'Worker 3')
    },
  )
  add(
    'Workers 2 and 3 will publish first. Compare the message sequence with the job IDs.',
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
        'Worker 1 will publish without marking the job sent. Compare the broker and the outbox.',
        'Published but unacknowledged',
        'The broker has a durable message for job 1. Its outbox transaction is still open.',
        [2, 3],
        (s) => send(s, 'Worker 1'),
      )
    add(
      mode === 'duplicate'
        ? 'Worker 1 will crash after publishing. Which transaction can PostgreSQL still roll back?'
        : 'Worker 1 will crash before publishing. What happens to its row lock?',
      'Worker 1 crashes',
      'Postgres terminates the session, rolls back its transaction and releases the lock. Committed broker writes survive.',
      [2],
      async (s) => {
        await disconnect(s, 'Worker 1')
      },
    )
    add(
      'Worker 2 will poll again. Does it need to wait for a timeout before taking job 1?',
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
          'The broker will reject the last attempt. Check whether a later poll picks up job 1.',
          'Job 1 is dead-lettered',
          'After three rejections, the job remains available for investigation. The claim query now skips it.',
          [1, 2],
          async (s) => {
            await finish(s, 'Worker 1', true)
            await emptyPoll(s, 'Worker 2', 100)
          },
          'Maya’s order still needs attention. Alert an operator, fix the cause and replay the event with its original ID so the warehouse can deduplicate it.',
        )
        return steps
      }
      add(
        `The broker will reject attempt ${i + 1}. Watch next_retry and the result of an immediate poll.`,
        `Delivery failed · retry in ${delay}s`,
        'The broker rejects job 1. The worker records the failure and commits. An immediate poll returns no rows.',
        [1, 2, 3],
        async (s) => {
          await finish(s, 'Worker 1', true)
          await emptyPoll(s, 'Worker 2', s.time)
        },
      )
      add(
        `The lab clock will advance ${delay}s. Will the same job be eligible again?`,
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
    mode === 'duplicate'
      ? 'Worker 2 will publish job 1 again. Count messages with the same job ID.'
      : 'The final worker will publish Maya’s event. Check Messages for order #1042.',
    mode === 'duplicate' ? 'Job 1 delivered twice' : 'All jobs delivered',
    mode === 'duplicate'
      ? 'Four messages for three jobs. Consumers need to deduplicate by job ID to avoid repeating a side effect.'
      : 'The last worker publishes job 1 and commits. Compare the message sequence with the job IDs to see delivery order.',
    [2, 3],
    async (s) => {
      await send(s, last)
      await finish(s, last)
    },
    {
      happy:
        'The warehouse can now reserve Maya’s shoes. Jobs 2 and 3 arrived first, so consumers cannot assume events will arrive in job ID order.',
      contention:
        'Skipping locked rows lets other orders progress while job 1 is busy. That trades strict ordering for throughput.',
      retry:
        'Maya’s event reached the broker on attempt three. Backoff spaced out the retries while other orders kept moving.',
      crash:
        'The pending row survived the worker crash. Another worker delivered Maya’s event without repeating checkout.',
    }[mode],
  )
  if (mode === 'duplicate') {
    add(
      'The warehouse will receive job 1 twice. How many pairs will it reserve?',
      'Two deliveries produce one reservation',
      'The warehouse handles both copies of order.created. The first insert reserves one pair. The second returns zero rows because job 1 already exists. Open SQL details to compare the results.',
      [3, 4],
      reserve,
      'The outbox protects the intent to publish. The unique reservation key protects the warehouse from applying that intent twice.',
    )
  }
  return steps
}

export const outbox = {
  ddl,
  plan,
  interrupt(s, worker) {
    return planPool(
      {
        jobs: s.lastSnapshot.committed.jobs,
        held: s.locks,
        offline: s.offline,
        killed: worker,
        warehouse: warehouseModes.includes(s.scenario),
      },
      operations,
    )
  },
  scenarios: {
    recovery: 'With outbox',
    pool: 'Worker pool',
    direct: 'Without outbox',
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
    const checkout = warehouseModes.includes(s.scenario)
    const reservations = checkout ? await s.read('SELECT * FROM reservations ORDER BY job_id') : []
    const warehouse = reservations.length
      ? `${reservations.length} ${reservations.length === 1 ? 'pair' : 'pairs'} reserved`
      : 'No reservation'
    const service = s.clients.has('Order service') ? 'Order saved' : 'Offline'
    const broker = `${messages.length} ${messages.length === 1 ? 'message' : 'messages'}`
    return {
      committed: { orders, jobs, messages, reservations },
      workers: workerSnapshot(s),
      tables: {
        Jobs: jobs.map((j) => ({
          id: j.id,
          event_type: j.event_type,
          status: owners.has(j.id) ? 'locked' : j.status,
          attempts: j.attempts,
          worker: owners.get(j.id) ?? null,
          ...(s.scenario === 'live' ? { available_at: j.available_at } : {}),
          next_retry: j.status === 'retry' ? `t+${j.available_at}s` : null,
          order_id: j.order_id,
          last_error: j.last_error,
        })),
        Messages: messages,
        Orders: orders,
        ...(checkout ? { Reservations: reservations } : {}),
      },
      stats:
        s.scenario === 'direct'
          ? [
              `${orders.length} order`,
              s.clients.has('Replacement service') ? 'Restarted' : service,
              broker,
              warehouse,
            ]
          : s.scenario === 'recovery'
            ? [
                service,
                'Job 1 · ' + jobs[0].status,
                owners.size ? 'Holding job 1' : 'Idle',
                broker,
                warehouse,
              ]
            : [
                `${orders.length} ${orders.length === 1 ? 'order' : 'orders'}`,
                `${jobs.filter((j) => ['pending', 'retry'].includes(j.status)).length} outstanding`,
                `${owners.size} locked`,
                `${messages.length} received`,
                ...(checkout ? [warehouse] : []),
              ],
    }
  },
}
