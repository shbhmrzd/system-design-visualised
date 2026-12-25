import test from 'node:test'
import assert from 'node:assert/strict'
import { LiveRun } from '../server/live.js'

async function queue(t) {
  let now = 0
  const run = new LiveRun(() => now)
  t.after(() => run.close())
  await run.start(false)
  const command = (action, options) => run.command({ action, ...options })
  const advance = async (seconds) => {
    for (let i = 0; i < seconds * 5; i++) {
      now += 200
      await run.enqueue(() => run.tick())
    }
    return command('read')
  }
  return { run, command, advance }
}

test('live orders queue at zero capacity, scale up to six real locks and drain on scale down', async (t) => {
  const { run, command, advance } = await queue(t)
  await command('resize', { size: 0 })
  await Promise.all([command('add', { count: 1 }), command('add', { count: 5 })])
  const waiting = await advance(5)
  assert.equal(waiting.tables.Jobs.length, 12)
  assert.ok(waiting.tables.Jobs.every((j) => j.status === 'pending'))
  await command('resize', { size: 6 })
  const claimed = await advance(3.6)
  assert.equal(new Set(claimed.workers.map((w) => w.pid)).size, 6)
  assert.deepEqual(
    claimed.workers.map((w) => w.jobId),
    [1, 2, 3, 4, 5, 6],
  )
  assert.deepEqual(
    await run.read('SELECT id FROM jobs ORDER BY id FOR UPDATE SKIP LOCKED'),
    [7, 8, 9, 10, 11, 12].map((id) => ({ id })),
  )
  await command('add', { count: 2 })
  const reduced = await command('resize', { size: 1 })
  assert.equal(reduced.workers.filter((w) => w.draining).length, 5)
  const settled = await advance(7)
  assert.equal(settled.workers.length, 1)
  assert.equal(settled.tables.Orders.length, 14)
  assert.ok(settled.tables.Jobs.some((j) => j.status === 'sent'))
  assert.ok(settled.tables.Jobs.some((j) => j.status === 'pending'))
  assert.equal(run.clients.has('Worker 6'), false)
})
test('live retries observe real eligibility times, recover and park a third failure', async (t) => {
  const { advance, command } = await queue(t)
  await command('resize', { size: 6 })
  await command('broker', { broker: 'first' })
  const failed = await advance(5)
  const retry = failed.tables.Jobs[0]
  assert.equal(retry.status, 'retry')
  assert.equal(retry.attempts, 1)
  assert.equal(retry.available_at, 7)
  const early = await advance(1.8)
  assert.equal(early.tables.Jobs[0].worker, null)
  const next = await advance(1)
  assert.ok(next.tables.Jobs[0].worker)
  const done = await advance(18)
  assert.ok(done.tables.Jobs.every((j) => j.status === 'sent' && j.attempts === 2))
  assert.equal(done.tables.Reservations.length, 6)
  await command('broker', { broker: 'down' })
  await command('add', { count: 1 })
  const dead = await advance(30)
  assert.equal(dead.tables.Jobs.at(-1).status, 'dead')
  assert.equal(dead.tables.Jobs.at(-1).attempts, 3)
  assert.equal(dead.tables.Messages.length, 6)
})
test('live crash after publish keeps the message, replaces the session and deduplicates', async (t) => {
  const { command, advance } = await queue(t)
  await command('broker', { broker: 'healthy' })
  const {
    workers: [worker],
  } = await advance(4)
  assert.equal(worker.phase, 'Published')
  const kill = { worker: worker.name, jobId: worker.jobId, claimId: worker.claimId }
  await assert.rejects(command('kill', { ...kill, claimId: 0 }), { status: 409 })
  const lost = await command('kill', kill)
  assert.equal(lost.workers[0].phase, 'Offline')
  await assert.rejects(command('kill', kill), { status: 409 })
  const done = await advance(40)
  assert.notEqual(done.workers[0].pid, worker.pid)
  assert.equal(done.tables.Messages.length, 7)
  assert.equal(done.tables.Reservations.length, 6)
  assert.equal(done.tables.Jobs[0].attempts, 1)
  assert.equal((await command('read', { since: done.events.at(-1).seq })).events.length, 0)
})
test('invalid live commands leave the queue untouched', async (t) => {
  const { command } = await queue(t)
  for (const input of [
    { action: 'resize', size: 7 },
    { action: 'resize', size: -1 },
    { action: 'resize', size: 1.2 },
    { action: 'add', count: 11 },
    { action: 'broker', broker: 'other' },
  ])
    await assert.rejects(command(input.action, input), { status: 400 })
  assert.equal((await command('read')).tables.Jobs.length, 6)
})

test('stream rate changes, stopping, and samples work without browser polls', async (t) => {
  const { command, advance } = await queue(t)
  await command('resize', { size: 0 })
  for (const rate of [-1, 20, 0.33, '1', null])
    await assert.rejects(command('rate', { rate }), { status: 400 })
  await command('rate', { rate: 0.5 })
  const slow = await advance(8)
  assert.equal(slow.tables.Orders.length, 10)
  assert.equal(slow.samples.at(-1).depth, 10)
  assert.equal(slow.samples.at(-1).latency, null)
  await command('rate', { rate: 2 })
  const fast = await advance(4)
  assert.equal(fast.tables.Orders.length, 18)
  await command('rate', { rate: 0 })
  const stopped = await advance(62)
  assert.equal(stopped.tables.Orders.length, 18)
  assert.equal(stopped.samples.length, 61)
  assert.equal(stopped.samples.at(-1).rate, 0)
})
test('metrics count real claims and commits, and include backoff in latency', async (t) => {
  const { command, advance } = await queue(t)
  await command('broker', { broker: 'first' })
  const { samples } = await advance(5)
  assert.equal(samples.at(-1).retries, 0)
  assert.equal(samples.at(-1).depth, 6 - samples.at(-1).size)
  await command('resize', { size: 6 })
  const retried = await advance(5)
  assert.ok(retried.samples.at(-1).retries > 0)
  const done = await advance(6)
  const point = done.samples.at(-1)
  const commits = done.events.filter((e) => e.action === 'Mark sent')
  assert.ok(commits.length > 0)
  assert.equal(point.throughput, commits.length / 10)
  assert.equal(point.latency, commits.reduce((sum, e) => sum + e.at, 0) / commits.length / 1000)
  assert.ok(point.latency > 10)
  const idle = await advance(24)
  assert.deepEqual(idle.samples.at(-1), {
    second: 40,
    size: 6,
    rate: 0,
    depth: 0,
    throughput: 0,
    retries: 0,
    latency: null,
  })
})
test('sustained traffic grows with two workers, drains with six, and outlives the inspector window', async (t) => {
  const { command, advance } = await queue(t)
  await command('broker', { broker: 'healthy' })
  await command('rate', { rate: 0.5 })
  const small = await advance(40)
  assert.ok(small.samples.at(-1).depth > 6)
  await command('resize', { size: 6 })
  const large = await advance(80)
  assert.ok(large.samples.at(-1).depth < small.samples.at(-1).depth)
  assert.ok(large.samples.at(-1).throughput > small.samples.at(-1).throughput)
  const long = await advance(220)
  assert.ok(long.sent > 150)
  assert.ok(long.tables.Orders.length < 150)
  assert.equal(long.tables.Orders.at(-1).id, 1041 + 176)
  await command('rate', { rate: 0 })
  const drained = await advance(20)
  assert.equal(drained.sent, 176)
  assert.equal(drained.stats[4], '176 reserved')
  assert.equal(drained.tables.Messages.length, drained.tables.Reservations.length)
})
test('overload limits outstanding jobs and resumes admission without a burst', async (t) => {
  const { command, advance } = await queue(t)
  await command('resize', { size: 0 })
  await command('rate', { rate: 2 })
  const full = await advance(105)
  assert.equal(full.space, 0)
  assert.equal(full.tables.Jobs.length, 200)
  await command('resize', { size: 1 })
  const resumed = await advance(8)
  assert.equal(resumed.tables.Orders.length, 201)
})

test('the oldest unfinished order survives a retry and disappears after completion or parking', async (t) => {
  const { command, advance } = await queue(t)
  const initial = await command('resize', { size: 6 })
  assert.equal(initial.serviceSeconds, 6)
  assert.deepEqual(initial.oldest, { orderId: 1042, age: 0 })
  await command('broker', { broker: 'first' })
  const backoff = await advance(5)
  assert.deepEqual(backoff.oldest, { orderId: 1042, age: 5 })
  const reclaimed = await advance(4)
  assert.deepEqual(reclaimed.oldest, { orderId: 1042, age: 9 })
  const done = await advance(17)
  assert.equal(done.oldest, null)
  await command('broker', { broker: 'down' })
  await command('add', { count: 1 })
  assert.deepEqual((await advance(8)).oldest, { orderId: 1048, age: 8 })
  const parked = await advance(20)
  assert.equal(parked.dead, 1)
  assert.equal(parked.oldest, null)
})
