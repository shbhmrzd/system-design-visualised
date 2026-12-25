import { setTimeout as delay } from 'node:timers/promises'
import { fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { Kafka, AssignerProtocol, Partitioners, logLevel } from 'kafkajs'
import { BrokerView } from './brokers.js'
import { LabError } from './engine.js'

const unavailable = () =>
  new LabError(503, 'Kafka is unavailable. Start the Kafka profile and retry.')
const maxConsumers = 6

export class KafkaRun {
  id = randomUUID()
  topic = 'orders-' + this.id.slice(0, 8)
  group = 'sales-' + this.id.slice(0, 8)
  touched = Date.now()
  busy = false
  processes = new Map()
  records = new Map()
  changes = []
  owners = new Map()
  nextConsumer = 1
  produced = 0
  remaining = 0
  split = false
  closed = false

  constructor() {
    this.broker = process.env.KAFKA_BROKER
    if (!this.broker) throw unavailable()
    const kafka = new Kafka({
      clientId: this.topic,
      brokers: this.broker.split(','),
      logLevel: logLevel.NOTHING,
      connectionTimeout: 1500,
      requestTimeout: 4500,
      retry: { retries: 3, initialRetryTime: 200 },
    })
    this.admin = kafka.admin()
    this.brokers = new BrokerView(this)
    this.producer = kafka.producer({
      allowAutoTopicCreation: false,
      idempotent: true,
      retry: { retries: 9, maxRetryTime: 3000 },
      metadataMaxAge: 2500,
      createPartitioner: Partitioners.DefaultPartitioner,
    })
  }

  note(message) {
    this.changes.unshift({ at: Date.now(), message })
    this.changes.length = Math.min(this.changes.length, 18)
  }

  async start() {
    try {
      await this.admin.connect()
      this.created = await this.admin.createTopics({
        topics: [
          {
            topic: this.topic,
            numPartitions: 4,
            replicationFactor: 3,
            configEntries: [{ name: 'min.insync.replicas', value: '2' }],
          },
        ],
        waitForLeaders: false,
      })
      if (!this.created) throw new Error('Topic already exists')
      // The controller can report a full ISR before each broker has applied
      // the new topic metadata. Probe each seed before clients start sending.
      const deadline = Date.now() + 20000
      await Promise.all(
        this.brokers.servers.map(async (address) => {
          const admin = new Kafka({
            brokers: [address],
            logLevel: logLevel.NOTHING,
            retry: { retries: 2 },
          }).admin()
          try {
            await admin.connect()
            for (;;) {
              const metadata = await admin
                .fetchTopicMetadata({ topics: [this.topic] })
                .catch(() => null)
              const partitions = metadata?.topics[0]?.partitions
              if (partitions?.length === 4 && partitions.every((p) => p.leader > 0)) break
              if (Date.now() >= deadline) throw new Error('Topic metadata not ready')
              await delay(250)
            }
          } finally {
            await admin.disconnect()
          }
        }),
      )
      while (!(await this.brokers.snapshot()).ready) {
        if (Date.now() >= deadline) throw new Error('Replicas are not ready')
        await delay(250)
      }
      await this.producer.connect()
      this.add()
      this.add()
      await this.stream()
      return await this.snapshot()
    } catch (e) {
      console.error('Kafka startup:', e.message)
      throw unavailable()
    }
  }

  add() {
    if (this.processes.size >= maxConsumers)
      throw new LabError(409, 'The lab allows up to six consumers.')
    const name = 'C' + this.nextConsumer++
    const child = fork(
      new URL('./kafka-consumer.js', import.meta.url),
      [this.broker, this.topic, this.group, name],
      { execArgv: [] },
    )
    this.processes.set(name, child)
    this.note(name + ' started. Waiting for Kafka to assign partitions.')
    child.on('message', (event) => {
      if (!this.processes.has(name)) return
      if (event.type === 'record') this.records.set(event.partition, { ...event, consumer: name })
      if (event.type === 'rebalance' && !this.rebalancing) {
        this.rebalancing = true
        this.note('Kafka requested a rebalance. Consumers are rejoining the group.')
      }
    })
    child.on('error', (error) => console.error('Kafka consumer:', error.message))
    child.once('exit', () => {
      if (this.processes.delete(name) && !this.closed) this.note(name + ' exited unexpectedly.')
    })
  }

  kill(name) {
    const child = this.processes.get(name)
    if (!child) throw new LabError(409, 'That consumer is no longer running.')
    child.kill('SIGKILL')
    this.processes.delete(name)
    this.note(name + ' killed without leaving the group. Kafka waits for the session to expire.')
  }

  async batch() {
    const messages = Array.from({ length: 11 }, (_, i) => {
      const id = this.produced + i + 1
      const product = i < 8 ? 'Blue' : ['Red', 'Gold', 'Mint'][i - 8]
      const salt = product === 'Blue' && this.split
      const partition = i < 8 ? (salt ? (id - 1) % 4 : 0) : i - 7
      return {
        partition,
        key: salt ? 'Blue:' + partition : product,
        value: JSON.stringify({ id, product }),
      }
    })
    // Retry only the affected partition when Kafka changes leaders mid-batch.
    for (const batch of Object.values(Object.groupBy(messages, (m) => m.partition))) {
      await this.producer.send({ topic: this.topic, messages: batch, acks: -1, timeout: 15000 })
    }
    this.produced += messages.length
  }

  async stream() {
    this.remaining = 30
    this.note('Streaming 11 orders per second for 30 seconds.')
    const tick = async () => {
      if (this.closed || !this.remaining) return
      this.remaining--
      this.sending = this.batch()
      await this.sending
      if (!this.remaining || this.closed) return
      this.timer = setTimeout(
        () =>
          tick().catch(() => {
            this.remaining = 0
            this.note('Producer stopped. Check the Kafka connection.')
          }),
        1000,
      )
    }
    await tick()
  }

  async command({ action, consumer, broker }) {
    this.touched = Date.now()
    if (action === 'killBroker' || action === 'restartBroker')
      await this.brokers.control(action, broker)
    else if (action === 'add') this.add()
    else if (action === 'kill') this.kill(consumer)
    else if (action === 'pause') {
      this.remaining = 0
      clearTimeout(this.timer)
      await this.sending
      this.note('Orders paused. Consumers can drain existing lag.')
    } else if (action === 'split' || action === 'product') {
      this.split = action === 'split'
      this.note(
        this.split
          ? 'Future Blue orders will use four keys. Existing records stay in place.'
          : 'Future Blue orders will all go to P0.',
      )
    } else if (action === 'stream' || action === 'burst') {
      if (this.remaining) throw new LabError(409, 'Pause the stream first.')
      await this.sending?.catch(() => {})
      if (action === 'burst') await this.batch()
      else await this.stream()
    } else if (action !== 'read') throw new LabError(400, 'Unknown Kafka action.')
    return this.snapshot()
  }

  async snapshot() {
    // Group coordination and log offsets can be unavailable while a leader
    // changes. Keep replication controls usable and label the last good sample.
    const [cluster, group] = await Promise.all([
      this.brokers.snapshot(),
      this.groupSnapshot().catch((error) => {
        if (!this.lastGroup) throw error
        return null
      }),
    ])
    if (group) this.lastGroup = group
    return {
      ...this.lastGroup,
      cluster,
      offsetsStale: !group,
      remaining: this.remaining,
      split: this.split,
      changes: this.changes,
    }
  }

  async groupSnapshot() {
    // Read commits first. An end offset sampled earlier than a new commit
    // could understate the log size while the producer is appending orders.
    const [
      {
        groups: [group],
      },
      offsets,
    ] = await Promise.all([
      this.admin.describeGroups([this.group]),
      this.admin.fetchOffsets({ groupId: this.group, topics: [this.topic] }),
    ])
    const ends = await this.admin.fetchTopicOffsets(this.topic)
    const members = group.members.map((m) => ({
      name: m.clientId,
      lanes:
        AssignerProtocol.MemberAssignment.decode(m.memberAssignment)?.assignment[this.topic] || [],
    }))
    const consumers = Array.from(
      new Set([...this.processes.keys(), ...members.map((m) => m.name)]),
      (name) => {
        const member = members.find((m) => m.name === name)
        return {
          name,
          lanes: member?.lanes || [],
          alive: this.processes.has(name),
          joined: !!member,
        }
      },
    )
    consumers.sort((a, b) => Number(a.name.slice(1)) - Number(b.name.slice(1)))
    const partitions = ends
      .sort((a, b) => a.partition - b.partition)
      .map(({ partition, high, low }) => {
        const owner = members.find((m) => m.lanes.includes(partition))?.name ?? null
        const committed = Number(
          offsets[0]?.partitions.find((p) => p.partition === partition)?.offset ?? -1,
        )
        return {
          partition,
          owner,
          end: Number(high),
          committed: committed < 0 ? null : committed,
          lag: Number(high) - (committed < 0 ? Number(low) : committed),
          record: this.records.get(partition),
        }
      })
    if (group.state === 'Stable' || group.state === 'Empty') {
      const moved = []
      for (const { partition, owner } of partitions) {
        const before = this.owners.get(partition)
        if (owner !== before && (owner || before))
          moved.push('P' + partition + ' ' + (before || '—') + ' → ' + (owner || '—'))
        this.owners.set(partition, owner)
      }
      if (moved.length) {
        this.lastAssignment = moved.join(' · ')
        this.note(this.lastAssignment)
      }
      if (this.rebalancing && !moved.length)
        this.note('Group stable. Partition owners stayed the same.')
      this.rebalancing = false
    }
    return {
      id: this.id,
      topic: this.topic,
      group: this.group,
      state: group.state,
      lastAssignment: this.lastAssignment,
      consumers,
      partitions,
    }
  }

  async close() {
    this.closed = true
    await this.brokers.release().catch((e) => console.error(e.message))
    clearTimeout(this.timer)
    const exits = Array.from(
      this.processes.values(),
      (child) =>
        new Promise((resolve) => {
          const timer = setTimeout(() => child.kill('SIGKILL'), 2000)
          child.once('exit', () => {
            clearTimeout(timer)
            resolve()
          })
          child.kill('SIGTERM')
        }),
    )
    await Promise.allSettled([...exits, this.sending])
    if (this.created) {
      await this.admin
        .deleteTopics({ topics: [this.topic] })
        .catch((e) => console.error('Kafka topic cleanup:', e.message))
      // A recently killed member can still be waiting for session expiry.
      await this.admin.deleteGroups([this.group]).catch(() => {})
    }
    await Promise.allSettled([this.producer.disconnect(), this.admin.disconnect()])
  }
}
