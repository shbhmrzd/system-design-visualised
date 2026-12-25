import { LabError, Run } from './engine.js'
import { operations } from './outbox.js'
import { workerSnapshot } from './worker-pool.js'
import { QueueMetrics } from './metrics.js'
import { capture } from './transfer.js'

const checkout = `WITH saved AS (
  INSERT INTO orders (id, state)
  SELECT id, 'created' FROM generate_series($1::int, $2::int) AS id
  RETURNING id
)
INSERT INTO jobs (order_id, event_type, available_at)
SELECT id, 'order.created', $3 FROM saved ORDER BY id
RETURNING *;`
const maxOutstanding = 200
const rates = [0, 0.25, 0.5, 0.75, 1, 2]
const processing = 3800
const publishing = 2200
const restart = 3000

// Each slot holds a real, independent transaction across timer ticks. Serialize
// the short SQL transitions with control requests so a frame always describes
// exactly one transition, even if a resize and a crash arrive together.
export class LiveRun extends Run {
  now = 0
  rate = 0
  metrics = new QueueMetrics()
  slots = new Map()
  events = []
  size = 2
  broker = 'sample'
  retryBase = 3
  consumed = 0
  tail = Promise.resolve()
  nextClaim = 0
  claimId = 0

  constructor(clock = () => performance.now()) {
    super('outbox', 'pool')
    this.scenario = 'live'
    this.clock = clock
  }

  async start(automatic = true) {
    await this.initialize()
    this.origin = this.clock()
    await this.resize(this.size)
    await this.add(6)
    this.metrics.sample(this)
    if (automatic) this.schedule()
    return {
      ...this.snapshot(),
      scenarios: this.lab.scenarios,
      ddl: this.lab.ddl,
      schema: this.schema,
      index: 1,
      steps: [],
      frames: [],
      trace: [],
      active: [],
    }
  }

  schedule() {
    if (this.closed || this.failed) return
    this.timer = setTimeout(async () => {
      try {
        await this.enqueue(() => this.tick())
      } catch (error) {
        if (!this.closed) console.error('Live queue stopped', error.message)
        this.failed = true
      }
      this.schedule()
    }, 180)
    this.timer.unref()
  }

  enqueue(work) {
    const task = this.tail.then(async () => {
      if (this.closed || this.failed) throw new LabError(410, 'Session closed. Reset the queue.')
      this.now = Math.floor(this.clock() - this.origin)
      this.time = Math.floor(this.now / 1000)
      return work()
    })
    this.tail = task.catch(() => {})
    return task
  }

  async close() {
    this.closed = true
    clearTimeout(this.timer)
    await this.tail
    return super.close()
  }

  async transition(work) {
    this.frames = []
    this.trace = []
    await work()
    for (const frame of this.frames) {
      const { tables, workers, stats, ...event } = frame
      this.metrics.record(event, this.now)
      this.events.push({
        ...event,
        seq: ++this.index,
        at: this.now,
        trace: this.trace.slice(frame.start, frame.end),
      })
    }
    // Keep a bounded history even if a user repeatedly crashes the same job.
    if (this.events.length > 1200) this.events.splice(0, this.events.length - 1200)
  }

  // Bound the disposable inspector tables during long streams. Only retire
  // completed rows after the warehouse has read every published message.
  async trim() {
    const { Jobs, Messages } = this.lastSnapshot.tables
    if (Messages.length !== this.consumed || Jobs.length - this.metrics.open.size < 150) return
    const ids = Jobs.filter((j) => j.status === 'sent' || j.status === 'dead')
      .slice(0, 50)
      .map((j) => j.id)
    const { rowCount } = await this.reader.query(
      `WITH retired AS (
      DELETE FROM jobs WHERE id=ANY($1::int[]) RETURNING id,order_id
    ), purchases AS (
      DELETE FROM orders WHERE id IN (SELECT order_id FROM retired)
    ), stock AS (
      DELETE FROM reservations WHERE job_id IN (SELECT id FROM retired)
    )
    DELETE FROM messages WHERE job_id IN (SELECT id FROM retired)`,
      [ids],
    )
    this.consumed -= rowCount
  }

  async add(count) {
    if (
      !Number.isInteger(count) ||
      count < 1 ||
      count > 10 ||
      this.metrics.open.size + count > maxOutstanding
    )
      throw new LabError(400, 'Add 1–10 orders at a time, up to 200 outstanding.')
    if (this.lastSnapshot) await this.trim()
    const first = 1042 + this.metrics.orders
    await this.transition(async () => {
      const jobs = await this.query('Order service', checkout, [
        first,
        first + count - 1,
        this.time,
      ])
      await capture(this, {
        from: 'Order service',
        to: 'PostgreSQL',
        action: 'Write',
        payload: { order_ids: jobs.map((j) => j.order_id), job_ids: jobs.map((j) => j.id) },
        notice:
          'Checkout commits each purchase and its delivery job together. Workers can now claim the new rows.',
      })
    })
  }

  async resize(size) {
    if (!Number.isInteger(size) || size < 0 || size > 6)
      throw new LabError(400, 'Choose 0–6 workers.')
    this.size = size
    for (let i = 1; i <= size; i++) {
      const name = 'Worker ' + i
      if (!this.slots.has(name)) this.slots.set(name, { i })
    }
    for (const [name, slot] of this.slots) {
      if (slot.i <= size || this.locks.has(name)) continue
      const client = this.clients.get(name)
      this.clients.delete(name)
      this.slots.delete(name)
      this.offline.delete(name)
      if (client) await client.end()
    }
  }

  command({ action, count, size, broker, worker, jobId, claimId, since, rate }) {
    this.touched = Date.now()
    return this.enqueue(async () => {
      if (action === 'add') await this.add(count)
      else if (action === 'rate') {
        if (!rates.includes(rate)) throw new LabError(400, 'Choose an available order rate.')
        this.rate = rate
        this.nextOrder = rate ? this.now + 1000 / rate : null
      } else if (action === 'resize') await this.resize(size)
      else if (action === 'broker') {
        if (!['healthy', 'sample', 'first', 'down'].includes(broker))
          throw new LabError(400, 'Unknown broker mode.')
        this.broker = broker
      } else if (action === 'kill') {
        const slot = this.slots.get(worker)
        if (
          !slot ||
          !this.locks.has(worker) ||
          this.locks.get(worker).id !== jobId ||
          slot.claimId !== claimId
        )
          throw new LabError(409, 'That claim already ended. Select a current worker.')
        await this.transition(() => operations.disconnect(this, worker))
        slot.due = this.now + restart
        await this.resize(this.size)
      } else if (action !== 'read') throw new LabError(400, 'Unknown queue control.')
      this.metrics.sample(this)
      return this.snapshot(since)
    })
  }

  async tick() {
    // Anchor arrivals to elapsed time, independently of the worker schedule.
    // Skip excess arrivals when full instead of queuing a catch-up burst.
    if (this.rate && this.now >= this.nextOrder) {
      const due = 1 + Math.floor(((this.now - this.nextOrder) * this.rate) / 1000)
      this.nextOrder += (due * 1000) / this.rate
      const count = Math.min(due, 10, maxOutstanding - this.metrics.open.size)
      if (count) await this.add(count)
    }
    await this.work()
    this.metrics.sample(this)
  }

  async work() {
    const { jobs, messages } = this.lastSnapshot.committed
    for (const [name, slot] of this.slots) {
      if (slot.due > this.now) continue
      this.offline.delete(name)
      const job = this.locks.get(name)
      if (!job) continue
      if (job.published) {
        await this.transition(() => operations.finish(this, name))
      } else if (
        this.broker === 'down' ||
        (job.attempts === 0 &&
          (this.broker === 'first' || (this.broker === 'sample' && job.id % 3 === 0)))
      ) {
        // Round up so a row is never eligible before the full backoff elapsed.
        this.time = Math.ceil(this.now / 1000)
        await this.transition(() => operations.finish(this, name, true))
      } else {
        await this.transition(() => operations.send(this, name))
        slot.due = this.now + publishing
        return
      }
      await this.resize(this.size)
      return
    }
    if (messages.length > this.consumed) {
      await this.transition(() => operations.reserve(this, messages[this.consumed - 1]?.seq ?? 0))
      this.consumed++
      return
    }
    if (this.now < this.nextClaim) return
    const ready = jobs.some(
      (j, i) =>
        !this.lastSnapshot.tables.Jobs[i].worker &&
        ['pending', 'retry'].includes(j.status) &&
        j.available_at <= this.time,
    )
    if (!ready) return
    for (const [name, slot] of this.slots) {
      if (slot.i > this.size || this.locks.has(name) || this.offline.has(name)) continue
      await this.transition(() => operations.take(this, name))
      slot.due = this.now + processing
      slot.claimId = ++this.claimId
      this.nextClaim = this.now + 520
      return
    }
  }

  snapshot(since = 0) {
    const { tables } = this.lastSnapshot
    const m = this.metrics
    // Map insertion order follows checkout, even across retries and reclaims.
    const oldest = m.open.values().next().value
    const stats = [
      `${m.orders} orders`,
      `${m.open.size} outstanding`,
      `${this.locks.size} locked`,
      `${m.messages} received`,
      `${m.reservations} reserved`,
    ]
    const workers = workerSnapshot(this).map((w) => {
      const slot = this.slots.get(w.name)
      return {
        ...w,
        draining: slot.i > this.size,
        attempt: w.jobId ? this.locks.get(w.name).attempts + 1 : null,
        claimId: slot.claimId,
        due: slot.due,
        duration:
          w.phase === 'Offline' ? restart : w.phase === 'Published' ? publishing : processing,
      }
    })
    return {
      id: this.id,
      scenario: 'live',
      now: this.now,
      size: this.size,
      broker: this.broker,
      workers,
      rate: this.rate,
      rates,
      space: maxOutstanding - m.open.size,
      serviceSeconds: (processing + publishing) / 1000,
      oldest: oldest
        ? { orderId: oldest.orderId, age: Math.floor((this.now - oldest.created) / 1000) }
        : null,
      sent: m.sent,
      dead: m.dead,
      samples: [...m.samples],
      activeQueue:
        this.rate > 0 ||
        this.locks.size > 0 ||
        this.offline.size > 0 ||
        tables.Messages.length > this.consumed ||
        tables.Jobs.some(
          (j) =>
            (this.size && j.status === 'pending') ||
            (j.status === 'retry' && (this.size || j.available_at * 1000 > this.now)),
        ),
      tables,
      stats,
      events: this.events.filter((e) => e.seq > since),
    }
  }
}
