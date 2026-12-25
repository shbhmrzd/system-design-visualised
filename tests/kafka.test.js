import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { KafkaRun } from '../server/kafka.js'

test(
  'real Kafka reallocates partitions after a crash, resumes from commits and splits new orders',
  {
    skip: process.env.TEST_KAFKA !== '1',
    timeout: 75000,
  },
  async (t) => {
    const run = new KafkaRun()
    t.after(() => run.close())
    const action = (action, consumer) => run.command({ action, consumer })
    async function waitFor(predicate) {
      const deadline = Date.now() + 22000
      let state
      do {
        state = await action('read')
        if (predicate(state)) return state
        await delay(300)
      } while (Date.now() < deadline)
      assert.fail(JSON.stringify(state))
    }
    const stable = (n) => (s) =>
      s.state === 'Stable' &&
      s.consumers.length === n &&
      s.consumers.every((c) => c.alive && c.joined) &&
      s.partitions.every((p) => p.owner)
    await run.start()
    await action('pause')
    const first = await waitFor(
      (s) => stable(2)(s) && s.partitions.every((p) => p.committed !== null),
    )
    assert.equal(first.partitions.length, 4)
    const batches = first.partitions[1].end
    assert.ok(batches >= 1)
    assert.deepEqual(
      first.partitions.map((p) => p.end),
      [8 * batches, batches, batches, batches],
    )
    await action('add')
    const three = await waitFor(stable(3))
    const victim = three.partitions[0].owner
    await action('kill', victim)
    await assert.rejects(action('kill', victim), { status: 409 })
    const backlog = await action('burst')
    assert.ok(backlog.partitions[0].lag >= 8)
    const recovered = await waitFor(
      (s) => stable(2)(s) && s.partitions[0].committed > backlog.partitions[0].committed,
    )
    assert.notEqual(recovered.partitions[0].owner, victim)
    assert.match(
      recovered.lastAssignment,
      new RegExp('P0 ' + victim + ' → ' + recovered.partitions[0].owner),
    )
    assert.ok(recovered.changes.some((c) => c.message.includes(victim + ' → ')))
    for (const c of recovered.consumers) await action('kill', c.name)
    const empty = await waitFor(
      (stableEmpty) =>
        stableEmpty.state === 'Empty' && stableEmpty.partitions.every((p) => !p.owner),
    )
    await action('split')
    const split = await action('burst')
    assert.deepEqual(
      split.partitions.map((p, i) => p.end - empty.partitions[i].end),
      [2, 3, 3, 3],
    )
    assert.deepEqual(
      split.partitions.map((p) => p.committed),
      empty.partitions.map((p) => p.committed),
    )
    await action('add')
    await waitFor(
      (s) => stable(1)(s) && s.partitions.every((p) => p.lag === 0 && p.committed === p.end),
    )
  },
)
