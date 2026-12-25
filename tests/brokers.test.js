import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { KafkaRun } from '../server/kafka.js'

// This test interrupts the shared Compose cluster. Run it only on a disposable stack.
test(
  'Kafka elects an in-sync replica, accepts writes on two brokers and restores all three copies',
  {
    skip: process.env.TEST_BROKER_FAILURE !== '1',
    timeout: 150000,
  },
  async (t) => {
    const run = new KafkaRun()
    t.after(() => run.close())
    const action = (action, broker) => run.command({ action, broker })
    async function waitFor(predicate) {
      const deadline = Date.now() + 42000
      let state
      do {
        state = await action('read')
        if (!state.cluster.stale && predicate(state)) return state
        await delay(600)
      } while (Date.now() < deadline)
      assert.fail(JSON.stringify(state))
    }
    await run.start()
    await action('pause')
    const first = await waitFor((s) => s.cluster.ready && s.state === 'Stable')
    const initial = first.cluster.partitions
    assert.equal(initial.length, 4)
    for (const p of initial) {
      assert.deepEqual([...p.replicas].sort(), [1, 2, 3])
      assert.ok(p.isr.includes(p.leader))
    }
    const id = initial[0].leader
    await assert.rejects(action('killBroker', 0), { status: 400 })
    await action('killBroker', id)
    await assert.rejects(action('killBroker', id === 1 ? 2 : 1), { status: 409 })
    const down = await waitFor(
      (s) =>
        !s.cluster.nodes[id - 1] &&
        s.cluster.partitions.every(
          (p) => p.isr.length === 2 && p.isr.includes(p.leader) && !p.isr.includes(id),
        ),
    )
    assert.notEqual(down.cluster.partitions[0].leader, id)
    assert.ok(initial[0].isr.includes(down.cluster.partitions[0].leader))
    assert.ok(down.changes.some((c) => c.message.includes('P0 B' + id + ' → ')))
    await action('burst')
    const written = await waitFor(
      (s) => !s.offsetsStale && s.partitions[0].end === first.partitions[0].end + 8,
    )
    assert.deepEqual(
      written.partitions.map((p, i) => p.end - first.partitions[i].end),
      [8, 1, 1, 1],
    )
    await action('restartBroker', id)
    const up = await waitFor(
      (s) => s.cluster.ready && !s.offsetsStale && s.partitions.every((p) => p.lag === 0),
    )
    assert.deepEqual(
      up.partitions.map((p) => p.end),
      written.partitions.map((p) => p.end),
    )
    assert.ok(up.cluster.partitions.every((p) => p.isr.includes(id)))
  },
)
