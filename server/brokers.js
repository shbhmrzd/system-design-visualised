import { connect } from 'node:net'
import { writeFile, readFile, unlink } from 'node:fs/promises'
import { LabError } from './engine.js'

// This volume is private to Compose. The marker is a short lease, so a
// crashed app or a closed browser cannot permanently strand a broker.
const control = process.env.LAB_BROKER_CONTROL
const marker = control && control + '/down'
const ids = [1, 2, 3]

async function heldBroker() {
  if (!marker) return null
  try {
    const [id, until, owner] = (await readFile(marker, 'utf8')).trim().split(' ')
    if (Number(until) * 1000 > Date.now()) return { id: Number(id), owner }
    await unlink(marker)
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  }
  return null
}

function reachable(address) {
  const [host, port] = address.split(':')
  return new Promise((resolve) => {
    const socket = connect({ host, port, timeout: 450 })
    const finish = (ok) => {
      socket.destroy()
      resolve(ok)
    }
    socket.once('connect', () => finish(true))
    socket.once('timeout', () => finish(false))
    socket.once('error', () => finish(false))
  })
}

export class BrokerView {
  constructor(run) {
    this.run = run
    this.servers = run.broker.split(',')
    this.previous = []
  }

  async snapshot() {
    const [nodes, held, metadata] = await Promise.all([
      Promise.all(this.servers.map(reachable)),
      heldBroker(),
      this.run.admin.fetchTopicMetadata({ topics: [this.run.topic] }).catch(() => null),
    ])
    const partitions = metadata?.topics[0]?.partitions
    const fresh = partitions?.length === 4
    if (fresh) {
      const next = partitions
        .map((p) => ({ id: p.partitionId, leader: p.leader, replicas: p.replicas, isr: p.isr }))
        .sort((a, b) => a.id - b.id)
      const changed = []
      for (const p of next) {
        const old = this.previous[p.id]
        if (!old) continue
        if (old.leader !== p.leader)
          changed.push('P' + p.id + ' ' + label(old.leader) + ' → ' + label(p.leader))
        if (old.isr.length !== p.isr.length)
          changed.push('P' + p.id + ' in sync ' + old.isr.length + ' → ' + p.isr.length)
      }
      if (changed.length) {
        this.lastChange = changed.join(' · ')
        this.run.note(this.lastChange)
      }
      this.previous = next
    }
    const ready =
      fresh &&
      !held &&
      nodes.every(Boolean) &&
      this.previous.every((p) => p.leader > 0 && p.isr.length === 3)
    return {
      nodes,
      held: held?.id,
      partitions: this.previous,
      ready,
      stale: !fresh,
      controls: !!control,
      lastChange: this.lastChange,
    }
  }

  async control(action, id) {
    if (!marker || !ids.includes(id)) throw new LabError(400, 'Select a lab broker.')
    if (action === 'killBroker') {
      if (!(await this.snapshot()).ready)
        throw new LabError(409, 'Wait for all three brokers to be in sync.')
      const expiry = Math.floor(Date.now() / 1000) + 120
      try {
        await writeFile(marker, id + ' ' + expiry + ' ' + this.run.id + '\n', { flag: 'wx' })
      } catch (e) {
        if (e.code === 'EEXIST') throw new LabError(409, 'A broker is already down.')
        throw e
      }
      this.run.note('B' + id + ' kill requested. Watch the leader and in-sync replicas.')
    } else {
      const held = await heldBroker()
      if (held?.id !== id) throw new LabError(409, 'Broker is already restarting.')
      await unlink(marker)
      this.run.note(
        'B' + id + ' restart requested. Its replicas must catch up before rejoining the ISR.',
      )
    }
  }

  async release() {
    if ((await heldBroker())?.owner === this.run.id) await unlink(marker)
  }
}
function label(id) {
  return id > 0 ? 'B' + id : 'no leader'
}
