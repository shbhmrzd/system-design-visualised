import React from 'react'
import { ArrowRight, ChevronDown } from 'lucide-react'
import './scale.css'

// The lab holds one connection and one lock per in-flight job. These are
// ideal worker rates, never an estimate of the database's write capacity.
export function lesson({ space, size, broker, rate, samples, workers, serviceSeconds, dead }) {
  if (!space)
    return 'The lab pauses arrivals at 200 unfinished orders. This is a lab safeguard. PostgreSQL capacity depends on the workload.'
  if (workers.some((w) => w.draining))
    return 'Removed workers finish their current jobs. Watch throughput as they stop taking new work.'
  if (!size) return 'Checkout stays open. With zero workers, every new order waits in PostgreSQL.'
  if (workers.some((w) => w.phase === 'Offline'))
    return 'The pool has lost capacity. Watch the released job and the oldest unfinished order while the worker restarts.'
  if (broker === 'down')
    return 'The broker is rejecting work. More workers would send more failed attempts. Restore the broker before scaling.'
  if (!rate) {
    if (dead)
      return 'A smaller queue can hide failures. Check the dead jobs before concluding that every order reached the warehouse.'
    return 'Try 0.5 orders/s with two workers, then scale to six. Can they clear the queue while orders keep arriving?'
  }
  const ceiling = size / serviceSeconds
  if (rate >= ceiling) {
    const gap = rate - ceiling
    if (!gap)
      return 'Arrival rate matches ideal capacity. A single retry leaves extra work with no spare capacity to clear it.'
    const need = Math.floor(rate * serviceSeconds) + 1
    return `At ${rate}/s, even perfect delivery falls behind by about ${Math.round(gap * 60)} jobs/min. ${need <= 6 ? 'Try ' + need + ' workers for spare capacity.' : 'Lower the rate to give this pool room to catch up.'}`
  }
  const current = samples.at(-1)
  const tenAgo = samples.at(-11)
  if (tenAgo && tenAgo.depth > current.depth && current.throughput > 0)
    return 'The queue is shrinking. Average latency can stay high because the orders finishing now waited earlier.'
  if (current.retries && broker !== 'healthy')
    return 'Retries compete with new orders for worker time. Switch to Accept all at the same rate to isolate their cost.'
  if (current.depth === 0)
    return 'No jobs are waiting. Extra workers can sit idle. Check whether the oldest unfinished order meets your delivery target.'
  return 'The pool has spare capacity on paper. Watch whether throughput overtakes arrivals and the oldest unfinished order gets younger.'
}

export function ScaleDecision({ data }) {
  const { size, serviceSeconds, oldest } = data
  return (
    <details className="scale-guide">
      <summary>
        <strong>When should we move beyond PostgreSQL?</strong>
        <span>
          Lab ceiling{' '}
          <b>
            {size} ÷ {serviceSeconds}s ≈ {Number((size / serviceSeconds).toFixed(2))}/s
          </b>
        </span>
        <span>
          Oldest open <b>{oldest ? `#${oldest.orderId} · ${oldest.age}s` : 'None'}</b>
        </span>
        <ChevronDown size={16} />
      </summary>
      <div className="scale-reading">
        <p>
          <b>Start with the workers.</b> This lab holds a row lock and connection for about{' '}
          {serviceSeconds} seconds per successful job. Retries take extra time. If adding workers
          clears the backlog at the same arrival rate, worker capacity was a constraint. PostgreSQL
          has no universal jobs/s cutoff. Test with your row sizes, hardware and checkout traffic.
        </p>
        <div className="scale-example">
          <h4>
            Flash sale <span>Illustrative load test</span>
          </h4>
          <p>
            Suppose checkout must stay below 200 ms for 95% of customers. Your test sustains 80
            jobs/s within that target. A one-minute sale brings 100 orders/s.
          </p>
          <div className="sale-math">
            <span>
              <b>(100 − 80) × 60 = 1,200</b> extra jobs
            </span>
            <ArrowRight size={15} />
            <span>
              <b>1,200 ÷ (80 − 40) = 30s</b> to catch up at 40 orders/s
            </span>
          </div>
          <p>
            At 80/s in arrival order, the last sale order waits about 15 seconds behind those jobs.
            The 30 seconds measures recovery of the whole queue. Would the stock reservation still
            be on time?
          </p>
        </div>
        <div className="scale-options">
          <section>
            <h4>Keep the PostgreSQL queue</h4>
            <p>
              Replay peak traffic with real checkout writes. Stay if checkout meets its target and
              the oldest open job returns to an acceptable age after a burst. Try an index on ready
              jobs, shorter transactions and cleanup of finished jobs first.
            </p>
          </section>
          <section>
            <h4>Move delivery to a dedicated queue</h4>
            <p>
              If more workers stop helping, check claim times, connection waits and disk I/O. Repeat
              the load test with the relay paused. If queue traffic pushes checkout past its target
              despite tuning, try moving delivery and retries to Amazon SQS.
            </p>
          </section>
        </div>
        <div className="scale-path">
          Order + outbox <ArrowRight /> Relay <ArrowRight /> SQS <ArrowRight /> Warehouse
        </div>
        <p>
          Keep the atomic checkout write. The relay publishes committed jobs to SQS. The warehouse
          still deduplicates by job ID. SQS isolates consumer retries, but the relay still reads
          PostgreSQL and the warehouse still needs enough capacity.
        </p>
        <div className="scale-links">
          <a
            target="_blank"
            rel="noreferrer"
            href="https://www.postgresql.org/docs/17/monitoring-stats.html"
          >
            PostgreSQL wait events ↗
          </a>
          <a
            target="_blank"
            rel="noreferrer"
            href="https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html"
          >
            Outbox with SQS ↗
          </a>
        </div>
      </div>
    </details>
  )
}
