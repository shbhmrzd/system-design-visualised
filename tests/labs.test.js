import test from 'node:test'
import assert from 'node:assert/strict'
import { Run } from '../server/engine.js'

async function play(lab, scenario) {
  const run = new Run(lab, scenario)
  try {
    const steps = []
    for (const _ of run.steps) steps.push(await run.advance())
    return steps
  } finally {
    await run.close()
  }
}

test('committed outbox rows are locked by separate workers and published out of order', async () => {
  const [start, first, all, , done] = await play('outbox', 'happy')
  assert.deepEqual(
    start.tables.Orders.map((r) => r.id),
    start.tables.Jobs.map((r) => r.order_id),
  )
  assert.deepEqual(
    first.tables.Jobs.map((r) => r.worker),
    ['Worker 1', null, null],
  )
  assert.deepEqual(
    all.tables.Jobs.map((r) => r.worker),
    ['Worker 1', 'Worker 2', 'Worker 3'],
  )
  assert.deepEqual(
    done.tables.Messages.map((m) => m.job_id),
    [2, 3, 1],
  )
  assert.ok(done.tables.Jobs.every((j) => j.status === 'sent' && j.attempts === 1))
})

test('blocking claim times out, then SKIP LOCKED gets a different row', async () => {
  const steps = await play('outbox', 'contention')
  assert.ok(steps[2].trace.some((x) => x.command === '55P03'))
  assert.equal(steps[3].tables.Jobs[1].worker, 'Worker 2')
})

test('rollback leaves no partial orders or jobs', async () => {
  assert.deepEqual((await play('outbox', 'rollback')).at(-1).tables, {
    Jobs: [],
    Orders: [],
    Messages: [],
  })
})

test('retry backoff, early poll and final outcome', async () => {
  const steps = await play('outbox', 'retry')
  assert.equal(steps[4].frames[0].action, 'Rejected')
  assert.equal(steps[4].frames[0].tables.Jobs[0].status, 'locked')
  assert.equal(steps[4].frames[0].end, 0)
  assert.equal(steps[4].frames[1].changes[0].row.status, 'retry')
  assert.equal(steps[4].tables.Jobs[0].next_retry, 't+1s')
  assert.equal(steps[6].tables.Jobs[0].next_retry, 't+3s')
  for (const i of [4, 6]) assert.equal(steps[i].trace.at(-1).rowCount, 0)
  const end = steps.at(-1)
  assert.equal(end.time, 3)
  assert.equal(end.tables.Jobs[0].attempts, 3)
  assert.equal(end.tables.Jobs[0].status, 'sent')
})

test('permanent failures are excluded even after time advances', async () => {
  const end = (await play('outbox', 'dead')).at(-1)
  assert.equal(end.tables.Jobs[0].status, 'dead')
  assert.equal(end.tables.Messages.length, 2)
  assert.equal(end.trace.at(-1).rowCount, 0)
})

for (const mode of ['crash', 'duplicate'])
  test('session termination: ' + mode, async () => {
    const steps = await play('outbox', mode)
    if (mode === 'duplicate') {
      const warehouse = steps.pop()
      assert.equal(warehouse.tables.Reservations.length, 1)
      assert.deepEqual(
        warehouse.trace.slice(1).map((t) => t.rowCount),
        [1, 0],
      )
    }
    const lost = steps.at(-3)
    assert.equal(lost.trace[0].rows[0].terminated, true)
    assert.equal(lost.tables.Jobs[0].status, 'pending')
    assert.equal(steps.at(-2).tables.Jobs[0].worker, 'Worker 2')
    assert.equal(
      steps.at(-1).tables.Messages.filter((m) => m.job_id === 1).length,
      mode === 'duplicate' ? 2 : 1,
    )
  })

test('duplicate delivery only credits the guarded account once', async () => {
  for (const mode of ['safe', 'naive']) {
    const { tables } = (await play('consumer', mode)).at(-1)
    assert.equal(tables.Deliveries.length, 2)
    assert.equal(tables.Accounts[0].balance, mode === 'safe' ? 50 : 100)
  }
})

test('read committed sees a new snapshot, repeatable read sees the original', async () => {
  for (const mode of ['committed', 'repeatable']) {
    const steps = await play('isolation', mode)
    assert.deepEqual(
      steps.at(-1).tables.Reads.map((r) => r.units),
      [10, 9, mode === 'committed' ? 9 : 10, 9],
    )
  }
})

test('version check prevents lost updates', async () => {
  for (const mode of ['guarded', 'unprotected']) {
    const steps = await play('optimistic', mode)
    assert.equal(steps[2].trace[0].rowCount, mode === 'guarded' ? 0 : 1)
    assert.equal(steps.at(-1).tables.Inventory[0].units, mode === 'guarded' ? 8 : 9)
  }
})

test('isolated elections release session and transaction locks', async () => {
  const runs = await Promise.all(['commit', 'disconnect'].map((mode) => play('election', mode)))
  for (const steps of runs) {
    assert.equal(steps[1].tables.Locks.length, 1)
    assert.equal(steps[2].tables.Locks.length, 0)
    assert.deepEqual(
      steps[3].tables.Election.map((e) => e.acquired),
      [true, false, true],
    )
  }
})

test('unknown labs and scenarios rejected before connecting', () => {
  assert.throws(() => new Run('constructor'), /Unknown lab/)
  assert.throws(() => new Run('outbox', '__proto__'), /Unknown scenario/)
})

test('the same checkout crash only reaches the warehouse with durable intent', async () => {
  const missing = await play('outbox', 'direct')
  const saved = await play('outbox', 'recovery')
  for (const run of [missing, saved]) {
    assert.equal(run[1].trace[0].rows[0].terminated, true)
    assert.deepEqual(run[1].tables.Orders, [{ id: 1042, state: 'created' }])
    assert.equal(run[1].tables.Messages.length, 0)
  }
  assert.equal(missing.at(-1).tables.Reservations.length, 0)
  assert.equal(missing.at(-1).tables.Jobs.length, 0)
  assert.equal(saved[1].tables.Jobs[0].status, 'pending')
  assert.equal(saved[2].tables.Jobs[0].worker, 'Worker 1')
  assert.equal(saved[3].tables.Messages[0].job_id, 1)
  assert.equal(saved[3].tables.Jobs[0].status, 'locked')
  assert.equal(saved[4].tables.Jobs[0].status, 'sent')
  assert.equal(saved[4].tables.Reservations.length, 0)
  assert.deepEqual(saved[5].tables.Reservations, [
    { job_id: 1, order_id: 1042, item: 'Running shoes', pairs: 1 },
  ])
})
test('each outbox step explains what to look for next or sums up the outcome', () => {
  for (const scenario of Object.keys(new Run('outbox').lab.scenarios)) {
    const { steps } = new Run('outbox', scenario)
    assert.ok(
      steps.every((s) => s.preview && s.detail),
      scenario,
    )
    assert.ok(steps.at(-1).takeaway, scenario)
  }
})

test('checkout handoffs carry query results and distinguish row changes from locks', async () => {
  const steps = await play('outbox', 'recovery')
  const [write, crash, claim, send, ack, reserve] = steps.map((s) => s.frames[0])
  assert.deepEqual(
    write.changes.map((c) => [c.table, c.id]),
    [
      ['orders', 1042],
      ['jobs', 1],
    ],
  )
  assert.deepEqual(crash.changes, [])
  assert.deepEqual(claim.changes, [])
  assert.deepEqual(claim.locks, [{ id: 1, before: null, after: 'Worker 1' }])
  assert.equal(send.payload.order_id, 1042)
  assert.equal(send.payload.event_type, 'order.created')
  assert.deepEqual(send.changes[0].row, steps[3].tables.Messages[0])
  assert.equal(ack.changes[0].previous.status, 'pending')
  assert.equal(ack.changes[0].row.status, 'sent')
  assert.deepEqual(ack.locks, [{ id: 1, before: 'Worker 1', after: null }])
  assert.equal(reserve.changes[0].row.pairs, 1)
})

test('interleaved publications and acknowledgments have separate database snapshots', async () => {
  const steps = await play('outbox', 'duplicate')
  assert.equal(steps[3].frames[0].tables.Messages.length, 1)
  assert.equal(steps[3].frames[0].tables.Jobs[1].status, 'locked')
  assert.equal(steps[3].frames[1].tables.Jobs[1].status, 'sent')
  assert.deepEqual(
    steps[3].frames.map((f) => [f.from, f.to, f.changes[0].table]),
    [
      ['Worker 2', 'Message broker', 'messages'],
      ['Worker 2', 'PostgreSQL', 'jobs'],
      ['Worker 3', 'Message broker', 'messages'],
      ['Worker 3', 'PostgreSQL', 'jobs'],
    ],
  )
  assert.deepEqual(
    steps.at(-1).frames.map((f) => f.changes.length),
    [1, 0],
  )
  assert.deepEqual(steps[5].frames[0].locks, [{ id: 1, before: 'Worker 1', after: null }])
})

test('frames cover every statement exactly once across all outbox scenarios', async () => {
  for (const scenario of Object.keys(new Run('outbox').lab.scenarios)) {
    const steps = await play('outbox', scenario)
    for (const step of steps) {
      assert.deepEqual(
        step.frames.flatMap((f) => step.trace.slice(f.start, f.end)),
        step.trace,
      )
      assert.deepEqual(step.frames.at(-1).stats, step.stats)
      if (scenario === 'rollback') assert.ok(step.frames.every((f) => !f.changes.length))
    }
  }
})

async function poolAt(step, scenario = 'pool') {
  const run = new Run('outbox', scenario)
  try {
    for (let i = 0; i < step; i++) await run.advance()
    return run
  } catch (error) {
    await run.close()
    throw error
  }
}
async function drain(run) {
  const history = []
  while (run.index < run.steps.length) history.push(await run.advance())
  return history
}

test('three real sessions hold separate rows and only the killed row becomes eligible', async () => {
  for (const id of [1, 2, 3]) {
    const r = await poolAt(4)
    try {
      const worker = 'Worker ' + id
      const workers = r.lastSnapshot.workers
      assert.equal(new Set(workers.map((w) => w.pid)).size, 3)
      assert.deepEqual(
        workers.map((w) => w.jobId),
        [1, 2, 3],
      )
      const probe = async () => r.read('SELECT id FROM jobs ORDER BY id FOR UPDATE SKIP LOCKED')
      assert.deepEqual(await probe(), [])
      const crash = await r.advance({ worker, jobId: id })
      assert.equal(crash.trace[0].rows[0].terminated, true)
      assert.equal(crash.trace[0].params[0], workers[id - 1].pid)
      assert.equal(crash.frames[0].workers[id - 1].phase, 'Offline')
      assert.deepEqual(await probe(), [{ id }])
      assert.equal(crash.tables.Jobs.filter((j) => j.worker).length, 2)
      const rest = await drain(r)
      const claim = rest.find((st) => st.frames[0].action === 'Claim')
      assert.equal(claim.frames[0].payload.job_id, id)
      assert.notEqual(claim.frames[0].to, worker)
      const { Jobs, Messages, Reservations } = rest.at(-1).tables
      assert.equal(Messages.length, 3)
      assert.equal(Reservations.length, 3)
      assert.ok(Jobs.every((j) => j.status === 'sent' && !j.worker))
    } finally {
      await r.close()
    }
  }
})

test('killing after publish redelivers once but reserves only one pair per order', async () => {
  for (const [scenario, step, count] of [
    ['pool', 5, 3],
    ['recovery', 4, 1],
  ]) {
    const r = await poolAt(step, scenario)
    try {
      assert.equal(r.lastSnapshot.workers[0].phase, 'Published')
      const crash = await r.advance({ worker: 'Worker 1', jobId: 1 })
      assert.equal(crash.tables.Messages.length, 1)
      const end = (await drain(r)).at(-1)
      assert.equal(end.tables.Messages.length, count + 1)
      assert.equal(end.tables.Reservations.length, count)
      assert.equal(end.tables.Reservations.filter((row) => row.job_id === 1).length, 1)
    } finally {
      await r.close()
    }
  }
})

test('killing all workers starts a fresh session and drains the pending jobs', async () => {
  const r = await poolAt(4)
  try {
    const first = r.lastSnapshot.workers[0].pid
    for (const id of [1, 2, 3]) await r.advance({ worker: 'Worker ' + id, jobId: id })
    assert.ok(r.lastSnapshot.workers.every((w) => w.phase === 'Offline'))
    const next = await r.advance()
    assert.notEqual(next.frames[0].workers[0].pid, first)
    assert.equal(next.frames[0].workers[0].jobId, 1)
    assert.equal((await drain(r)).at(-1).tables.Reservations.length, 3)
  } finally {
    await r.close()
  }
})

test('only the live owner of a specific job can be terminated', async () => {
  const r = await poolAt(2)
  try {
    for (const worker of ['Inspector', 'Worker 2', 'Supervisor', r.reader.processID]) {
      await assert.rejects(r.advance({ worker, jobId: 1 }), { status: 409 })
    }
    await assert.rejects(r.advance({ worker: 'Worker 1', jobId: 2 }), { status: 409 })
    assert.equal(r.index, 2)
    await r.advance({ worker: 'Worker 1', jobId: 1 })
    await assert.rejects(r.advance({ worker: 'Worker 1', jobId: 1 }), { status: 409 })
    assert.equal((await drain(r)).at(-1).tables.Messages.length, 3)
  } finally {
    await r.close()
  }
})

test('fixed windows and token buckets face the same seven stock checks', async () => {
  for (const mode of ['fixed', 'bucket']) {
    const steps = await play('limiting', mode)
    const { Requests, Quota } = steps.at(-1).tables
    assert.deepEqual(
      steps.map((s) => s.time),
      [5, 6, 7],
    )
    assert.deepEqual(
      Requests.map((r) => r.at_second),
      [5, 5, 5, 6, 6, 6, 7],
    )
    assert.deepEqual(
      Requests.map((r) => r.status),
      mode === 'fixed' ? [200, 200, 200, 200, 200, 200, 429] : [200, 200, 200, 429, 429, 429, 200],
    )
    assert.equal(Number(steps[1].tables.Quota[0].remaining), mode === 'fixed' ? 0 : 0.5)
    assert.equal(Number(Quota[0].remaining), 0)
    const decisions = steps.flatMap((s) => s.trace.filter((t) => t.sql.includes('remaining - 1')))
    assert.deepEqual(
      decisions.map((d) => d.rowCount),
      Requests.map((r) => (r.status === 200 ? 1 : 0)),
    )
  }
})

test('short labs prompt the next prediction and finish with a takeaway', async () => {
  for (const lab of [
    'limiting',
    'consumer',
    'isolation',
    'optimistic',
    'election',
    'aggregation',
    'hotkeys',
    'fanout',
    'stampede',
  ]) {
    const { scenarios } = new Run(lab).lab
    for (const mode of Object.keys(scenarios)) {
      const steps = await play(lab, mode)
      assert.ok(
        steps.slice(0, -1).every((s) => s.preview?.includes('?')),
        lab + ' ' + mode,
      )
      assert.ok(steps.at(-1).takeaway, lab + ' ' + mode)
      if (lab === 'election') {
        assert.equal(steps[0].stats[0], 'Holds key 42')
        assert.equal(steps.at(-1).stats[2], mode === 'disconnect' ? 'Holds key 42' : 'No lock')
      }
    }
  }
})

test('side-by-side bursts share the same instant and retain fractional tokens', async (t) => {
  const run = new Run('limiting', 'compare')
  t.after(() => run.close())
  await run.advance()
  const send = (ms, count) => run.burst({ ms, count, index: run.index })
  const first = await send(5000, 3)
  const second = await send(6000, 3)
  const third = await send(7000, 1)
  for (const policy of ['fixed', 'bucket']) {
    const guided = (await play('limiting', policy)).at(-1).tables.Requests
    assert.deepEqual(
      [first, second, third].flatMap((r) => r[policy].responses),
      guided.map(({ status, remaining }) => ({ status, remaining: Number(remaining) })),
    )
  }
  assert.equal(second.bucket.remaining, 0.5)
  assert.equal(third.bucket.remaining, 0)
  assert.equal((await send(8999, 1)).bucket.remaining, 0.9995)
  assert.equal((await send(9000, 1)).bucket.remaining, 0)
  const full = await send(33000, 10)
  for (const mode of ['fixed', 'bucket']) {
    assert.equal(full[mode].before, 3)
    assert.equal(full[mode].responses.filter((r) => r.status === 200).length, 3)
  }
  assert.equal((await send(33000, 2)).bucket.remaining, 0)
})
test('side-by-side limits reject stale bursts, bad inputs, and clock reversal', async (t) => {
  const run = new Run('limiting', 'compare')
  t.after(() => run.close())
  await run.advance()
  const valid = { index: 1, ms: 100, count: 1 }
  const sent = run.burst(valid)
  await assert.rejects(run.burst(valid), { status: 409 })
  await sent
  await assert.rejects(run.burst(valid), { status: 409 })
  for (const bad of [{ ms: 99 }, { ms: 101.5 }, { count: 11 }, { count: 0 }, { count: '3' }])
    await assert.rejects(run.burst({ ...valid, index: 2, ...bad }), { status: 400 })
  const second = await run.burst({ ...valid, index: 2 })
  assert.equal(second.bucket.remaining, 1)
  assert.equal(second.fixed.remaining, 1)
})

test('Flink replay replaces a window total and conserves sales across both outputs', async () => {
  for (const mode of ['strict', 'grace']) {
    const steps = await play('aggregation', mode)
    const grace = mode === 'grace'
    const total = grace ? 75 : 60
    assert.deepEqual(
      steps.map((s) => s.tables.Dashboard[0]?.total),
      [undefined, undefined, 60, total, total, total],
    )
    assert.equal(steps[2].stats[1], grace ? '$60 retained' : 'State cleared')
    assert.equal(steps[4].stats[1], 'State cleared')
    const t = steps.at(-1).tables
    assert.deepEqual(t.Dashboard, [{ shop: 'store', start_s: 0, total }])
    assert.deepEqual(
      t['Late sales'].map((s) => s.arrival_id),
      grace ? [6] : [4, 6],
    )
    assert.equal(total + t['Late sales'].reduce((sum, s) => sum + s.dollars, 0), 80)
    assert.deepEqual(
      t.Arrivals.map((s) => s.event_s ?? s.watermark_s),
      [2, 8, 10, 6, 16, 9],
    )
  }
})

test('fanout moves work to publication without changing what readers see', async () => {
  const push = await play('fanout', 'push')
  const pull = await play('fanout', 'pull')
  assert.deepEqual(
    push.map((s) => s.tables.Feed.length),
    [0, 0, 8, 8, 8],
  )
  assert.ok(pull.every((s) => s.tables.Feed.length === 0))
  assert.equal(push[1].tables.Posts.length, 1)
  assert.equal(new Set(push[2].tables.Feed.map((r) => r.reader)).size, 8)
  assert.deepEqual(
    push[3].tables.Views.map((v) => v.reader),
    ['Maya'],
  )
  assert.deepEqual(push[4].tables.Views, pull[4].tables.Views)
  assert.deepEqual(
    push[4].tables.Views.map((v) => [v.reader, v.post_id]),
    [
      ['Leo', 42],
      ['Maya', 42],
    ],
  )
})

test('coalescing shares an in-flight price lookup and both designs serve the next hit from cache', async () => {
  for (const mode of ['independent', 'shared']) {
    const [warm, expired, loaded, hit] = await play('stampede', mode)
    const count = mode === 'shared' ? 1 : 6
    assert.equal(warm.tables.Cache[0].price, 90)
    assert.equal(expired.tables.Requests.filter((r) => r.result === 'Miss').length, 6)
    assert.equal(loaded.trace.filter((q) => q.actor.startsWith('Origin ')).length, count)
    assert.equal(hit.tables['Origin reads'].length, count)
    assert.equal(hit.tables.Requests.length, 7)
    assert.equal(hit.tables.Requests.at(-1).result, 'Hit')
    assert.ok(hit.tables.Requests.every((r) => r.price === 70))
  }
})

test('a full hot partition holds orders upstream and spare workers cannot change ownership', async () => {
  const steps = await play('hotkeys', 'sale')
  for (const [index, step] of steps.entries()) {
    const { Partitions, Events, Totals, Workers } = step.tables
    assert.equal(Events.length, step.time * 11)
    assert.equal(new Set(Events.map((e) => e.order_id)).size, Events.length)
    assert.equal(Workers.filter((w) => w.lane != null).length, 4)
    for (const p of Partitions) {
      assert.ok(p.processed <= 4 && p.buffered <= 8)
      assert.ok(!p.upstream || p.buffered === 8)
      const lane = Events.filter((e) => e.lane === p.lane)
      const order = lane.map((e) => e.done_s ?? (e.stage === 'Buffered' ? 5 : 6))
      assert.deepEqual(
        order,
        order.toSorted((a, b) => a - b),
      )
    }
    const lag = Partitions.reduce((n, p) => n + p.upstream + p.buffered, 0)
    assert.equal(lag + Totals.reduce((n, p) => n + p.orders, 0), Events.length)
    if (index < 5) {
      assert.deepEqual(
        Partitions.map((p) => p.offered),
        [8, 1, 1, 1],
      )
      assert.deepEqual(
        Partitions.map((p) => p.processed),
        [4, 1, 1, 1],
      )
      assert.equal(lag, step.time * 4)
    }
  }
  assert.deepEqual(
    steps.map((s) => s.tables.Partitions[0].buffered),
    [4, 8, 8, 8, 8, 0],
  )
  assert.deepEqual(
    steps.map((s) => s.tables.Partitions[0].upstream),
    [0, 0, 4, 8, 8, 0],
  )
  assert.deepEqual(
    steps.map((s) => s.tables.Partitions[0].admitted),
    [8, 8, 4, 4, 4, 2],
  )
  const held = steps[2].tables.Events.filter((e) => e.stage === 'Upstream')
  assert.ok(held.every((e) => e.admitted_s === null))
  assert.deepEqual(
    steps[3].tables.Events.filter((e) => e.lane === 0 && e.admitted_s === 4).map((e) => e.order_id),
    held.map((e) => e.order_id),
  )
  assert.deepEqual(steps[3].tables.Events, steps[4].tables.Events)
  assert.deepEqual(
    steps[4].tables.Workers.filter((w) => w.lane === null).map((w) => w.worker),
    [5, 6, 7, 8],
  )
})

test('splitting preserves every order and merges partial counts into the original product totals', async () => {
  const steps = await play('hotkeys', 'sale')
  const original = steps[3].tables.Events
  const { Events, Workers, Totals, Partials, Partitions } = steps.at(-1).tables
  assert.equal(Workers.length, 4)
  const source = (rows) =>
    rows.map(({ order_id, product, arrived_s }) => [order_id, product, arrived_s])
  assert.deepEqual(source(Events), source(original))
  assert.deepEqual(
    Partitions.map((p) => p.offered),
    [2, 3, 3, 3],
  )
  assert.ok(Events.every((e) => e.done_s === e.arrived_s))
  assert.deepEqual(
    Partials.filter((row) => row.product === 'Blue').map((row) => row.orders),
    [8, 8, 8, 8],
  )
  assert.deepEqual(Object.fromEntries(Totals.map((t) => [t.product, t.orders])), {
    Blue: 32,
    Gold: 4,
    Mint: 4,
    Red: 4,
  })
})
