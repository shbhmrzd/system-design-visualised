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
