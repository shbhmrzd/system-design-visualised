// Sample on the server so throttled browser tabs see the same history.
// An order is complete once a worker commits 'sent', even after a redelivery.
export class QueueMetrics {
  open = new Map()
  completions = []
  retries = []
  samples = []
  orders = 0
  sent = 0
  dead = 0
  messages = 0
  reservations = 0

  record({ action, payload, changes }, now) {
    const job = this.open.get(payload.job_id)
    if (action === 'Write') {
      payload.job_ids.forEach((id, i) => {
        this.open.set(id, { orderId: payload.order_ids[i], created: now, claimed: false })
      })
      this.orders += payload.job_ids.length
    } else if (action === 'Claim') {
      if (job.claimed) this.retries.push(now)
      job.claimed = true
    } else if (action === 'Mark sent') {
      this.completions.push({ at: now, latency: now - job.created })
      this.open.delete(payload.job_id)
      this.sent++
    } else if (action === 'Record failure' && payload.status === 'dead') {
      this.open.delete(payload.job_id)
      this.dead++
    } else if (action === 'Publish') this.messages++
    else if (action === 'Deliver' && changes.length) this.reservations++
  }

  sample({ now, locks, size, rate }) {
    const second = Math.floor(now / 1000)
    const cutoff = now - 10000
    while (this.completions[0]?.at <= cutoff) this.completions.shift()
    while (this.retries[0] <= cutoff) this.retries.shift()
    const n = this.completions.length
    const point = {
      second,
      size,
      rate,
      depth: this.open.size - locks.size,
      throughput: n / 10,
      retries: this.retries.length,
      latency: n ? this.completions.reduce((total, c) => total + c.latency, 0) / n / 1000 : null,
    }
    if (this.samples.at(-1)?.second === second) this.samples.pop()
    this.samples.push(point)
    while (this.samples[0].second < second - 60) this.samples.shift()
  }
}
