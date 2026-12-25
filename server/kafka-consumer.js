// One process per consumer so the lab can demonstrate a missed heartbeat.
// SIGKILL bypasses LeaveGroup. Normal lab cleanup uses disconnect instead.
import { Kafka, logLevel } from 'kafkajs'
import { setTimeout as delay } from 'node:timers/promises'

const [broker, topic, groupId, clientId] = process.argv.slice(2)
const kafka = new Kafka({ brokers: broker.split(','), clientId, logLevel: logLevel.NOTHING })
const consumer = kafka.consumer({
  groupId,
  sessionTimeout: 7000,
  heartbeatInterval: 1000,
  rebalanceTimeout: 12000,
  maxWaitTimeInMs: 200,
  metadataMaxAge: 2500,
  allowAutoTopicCreation: false,
})
process.once('disconnect', () => process.exit(0))
process.once('SIGTERM', async () => {
  await consumer.disconnect()
  process.exit(0)
})
consumer.on(consumer.events.CRASH, ({ payload }) => {
  if (!payload.restart) process.exit(1)
})
consumer.on(consumer.events.REBALANCING, () => process.send({ type: 'rebalance' }))
await consumer.connect()
// A newly restarted broker can learn about a topic slightly later than
// the broker that answered the admin client's metadata request.
const deadline = Date.now() + 10000
for (;;) {
  try {
    await consumer.subscribe({ topic, fromBeginning: true })
    break
  } catch (error) {
    if (!error.retriable || Date.now() >= deadline) throw error
    await delay(250)
  }
}
await consumer.run({
  autoCommitThreshold: 1,
  async eachMessage({ partition, message }) {
    process.send({
      type: 'record',
      partition,
      offset: Number(message.offset),
      key: message.key.toString(),
      order: JSON.parse(message.value).id,
    })
    // A single slow handler per consumer, even when it owns several partitions.
    await delay(250)
  },
})
