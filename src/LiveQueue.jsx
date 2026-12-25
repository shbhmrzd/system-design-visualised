import React, { useEffect, useRef, useState } from 'react'
import {
  Activity,
  ArrowRight,
  ChevronDown,
  Info,
  Minus,
  Plus,
  ShoppingBag,
  Timer,
  Users,
} from 'lucide-react'
import { AnimatedDiagram, Statements, TableChanges } from './Flow'
import { Worker } from './WorkerPool'
import { ScaleDecision, lesson } from './ScaleDecision'
import { QueueTrends } from './QueueTrends'
import './live.css'

// Read only new events. A single request lane keeps responses ordered without
// dropping clicks when a poll is in flight. Worker timers run on the server.
function useQueue(initial, post) {
  const [data, setData] = useState(initial)
  const [error, setError] = useState('')
  const [failed, setFailed] = useState(false)
  const last = useRef(initial.events.at(-1).seq)
  const pending = useRef(0)
  const currentSize = useRef(initial.size)
  const lane = useRef(Promise.resolve())
  const stopped = useRef(false)
  function command(action, params = {}) {
    pending.current++
    lane.current = lane.current
      .then(async () => {
        if (stopped.current) return
        const args =
          action === 'resize'
            ? { size: Math.max(0, Math.min(6, currentSize.current + params.delta)) }
            : params
        const next = await post('live', { id: initial.id, action, ...args, since: last.current })
        currentSize.current = next.size
        if (stopped.current) return
        if (next.events.length) last.current = next.events.at(-1).seq
        setData((prev) => ({
          ...next,
          events: next.events.length ? [...prev.events, ...next.events].slice(-1200) : prev.events,
        }))
        if (action !== 'read') setError('')
      })
      .catch((e) => {
        if (stopped.current) return
        setError(e.message)
        if (action === 'read') {
          stopped.current = true
          setFailed(true)
        }
      })
      .finally(() => pending.current--)
  }
  const watching = data.activeQueue || data.now - data.events.at(-1).at < 1400
  useEffect(
    () => () => {
      stopped.current = true
    },
    [],
  )
  useEffect(() => {
    if (failed) return
    const timer = setInterval(
      () => {
        if (!stopped.current && !pending.current) command('read')
      },
      watching ? 320 : 1000,
    )
    return () => clearInterval(timer)
  }, [watching, failed])
  return { data, command, error, failed }
}

const sec = (ms) => Math.max(0, Math.ceil(ms / 1000))
function title(event) {
  const { action, payload: p, from, to } = event
  switch (action) {
    case 'Write':
      return p.order_ids.length === 1
        ? 'Order #' + p.order_ids[0] + ' queued'
        : p.order_ids.length + ' orders queued'
    case 'Claim':
      return to + ' locked job ' + p.job_id
    case 'Publish':
      return from + ' published job ' + p.job_id
    case 'Mark sent':
      return from + ' committed job ' + p.job_id
    case 'Rejected':
      return 'Broker rejected job ' + p.job_id
    case 'Record failure':
      return 'Job ' + p.job_id + (p.status === 'dead' ? ' parked' : ' scheduled for retry')
    case 'Disconnect':
      return from + ' released job ' + p.job_id
    case 'Deliver':
      return (
        'Job ' + p.job_id + (event.changes.length ? ' reserved a pair' : ' skipped as duplicate')
      )
  }
}
function explain(event) {
  const { action, payload: p, from, to } = event
  if (action === 'Record failure')
    return p.status === 'dead'
      ? 'Three attempts failed. The job stays in the table for investigation and workers skip it.'
      : `Attempt ${p.attempts} failed. The worker released the row and set available_at to ${event.changes[0].row.available_at}s. Other jobs can run during backoff.`
  if (action === 'Disconnect')
    return 'PostgreSQL rolled back this session. Another worker can pick up the same job. Any message already accepted by the broker survives.'
  if (event.notice) return event.notice
  return {
    Claim: `${to} claimed the earliest eligible row. SKIP LOCKED lets other workers take different orders without waiting.`,
    Publish:
      'The broker saved a message on a separate connection. Kill this worker before commit to see a duplicate delivery.',
    'Mark sent': `${from} committed attempt ${p.attempts} and released its lock. This job is no longer eligible.`,
    Deliver:
      'The warehouse reserved one pair of running shoes. The job ID prevents duplicate reservations.',
  }[action]
}

function EventTrace({ events, Sql, orders, order, follow }) {
  const [pin, setPin] = useState(null)
  const filtered = order
    ? events.filter((e) => e.payload.order_id === order || e.payload.order_ids?.includes(order))
    : events
  const event = filtered.find((e) => e.seq === pin) || filtered.at(-1)
  return (
    <section className="live-trace">
      <div className="trace-bar">
        <strong>
          <Activity size={16} />
          Event trace
        </strong>
        <select
          aria-label="Trace order"
          value={order}
          onChange={(e) => {
            setPin(null)
            follow(Number(e.target.value))
          }}
        >
          <option value={0}>All orders</option>
          {orders.map((o) => (
            <option key={o.id} value={o.id}>
              Order #{o.id}
            </option>
          ))}
        </select>
        <button className="follow-events" disabled={!pin} onClick={() => setPin(null)}>
          {pin ? 'Follow latest' : 'Following latest'}
        </button>
      </div>
      {!event ? (
        <div className="live-note">No recent handoffs for this order.</div>
      ) : (
        <>
          <div className="event-browser">
            <div className="event-list" key={order}>
              {filtered
                .slice(-100)
                .reverse()
                .map((e) => (
                  <button
                    key={e.seq}
                    aria-pressed={event.seq === e.seq}
                    onClick={() => setPin(e.seq)}
                  >
                    <time>{(e.at / 1000).toFixed(1)}s</time>
                    <span>{title(e)}</span>
                  </button>
                ))}
            </div>
            <div className="event-summary">
              {pin && <strong className="pinned">Pinned · {title(event)}</strong>}
              <div className="route">
                <b>{event.from}</b>
                {event.from !== event.to && (
                  <>
                    <ArrowRight />
                    <b>{event.to}</b>
                  </>
                )}
              </div>
              <p>{explain(event)}</p>
              <div className="data-values">
                {Object.entries(event.payload).map(([key, v]) => (
                  <span key={key}>
                    {key} <strong>{Array.isArray(v) ? v.join(', ') : v}</strong>
                  </span>
                ))}
              </div>
            </div>
          </div>
          <div className="evidence" key={event.seq}>
            <Statements queries={event.trace} Sql={Sql} />
            <TableChanges frame={event} />
          </div>
        </>
      )}
    </section>
  )
}

export function LiveQueue({ initial, lab, post, Sql, Inspector, Drawer, reset }) {
  const { data, command, error, failed } = useQueue(initial, post)
  const {
    workers,
    size,
    broker,
    tables,
    now,
    stats,
    events,
    space: left,
    rate,
    rates,
    samples,
    sent,
    dead,
  } = data
  const [expanded, setExpanded] = useState(true)
  const [panel, setPanel] = useState(null)
  const [tab, setTab] = useState('Jobs')
  const [order, setOrder] = useState(0)
  const [batch, setBatch] = useState(5)
  const latest = events.at(-1)
  const frame = {
    ...latest,
    stats,
    workers,
    idle: now - latest.at >= 1400,
    packets: events.slice(-8).filter((e) => now - e.at < 850),
  }
  const open = (kind, arg) => setPanel({ kind, arg })
  const kill = (w) => command('kill', { worker: w.name, jobId: w.jobId, claimId: w.claimId })
  const count = Math.min(left, batch)
  const waiting = tables.Jobs.filter((j) => j.status === 'pending' || j.status === 'retry').sort(
    (a, b) => a.available_at - b.available_at || a.id - b.id,
  )
  const ready = waiting.filter((j) => j.available_at * 1000 <= now)
  const delayed = waiting.slice(ready.length)
  const held = workers.filter((w) => w.jobId).length
  const state = { ...initial, ...data, frames: [frame] }
  return (
    <div className="live-queue">
      <div className="live-tools">
        <div className="add-orders">
          <select
            aria-label="Orders per batch"
            disabled={!left || failed}
            value={count}
            onChange={(e) => setBatch(Number(e.target.value))}
          >
            {!left && <option value={0}>0</option>}
            {Array.from({ length: Math.min(left, 10) }, (_, i) => (
              <option key={i}>{i + 1}</option>
            ))}
          </select>
          <button
            className="btn primary"
            disabled={!left || failed}
            onClick={() => command('add', { count })}
          >
            <ShoppingBag />
            Add {count === 1 ? 'order' : 'orders'}
          </button>
        </div>
        <label className="stream-control">
          Stream
          <select
            aria-label="Incoming orders per second"
            value={rate}
            disabled={failed}
            onChange={(e) => command('rate', { rate: Number(e.target.value) })}
          >
            {rates.map((r) => (
              <option key={r} value={r}>
                {r === 0 ? 'Off' : r === 1 ? '1 order/s' : r + ' orders/s'}
              </option>
            ))}
          </select>
        </label>
        <div className="resize-pool">
          <Users size={16} />
          Workers
          <div>
            <button
              aria-label="Remove worker"
              disabled={!size || failed}
              onClick={() => command('resize', { delta: -1 })}
            >
              <Minus />
            </button>
            <output aria-label="Worker count">{size}</output>
            <button
              aria-label="Add worker"
              disabled={size === 6 || failed}
              onClick={() => command('resize', { delta: 1 })}
            >
              <Plus />
            </button>
          </div>
        </div>
        <label className="broker-control">
          Broker
          <select
            aria-label="Broker behavior"
            disabled={failed}
            value={broker}
            onChange={(e) => command('broker', { broker: e.target.value })}
          >
            <option value="healthy">Accept all</option>
            <option value="sample">Fail every 3rd job once</option>
            <option value="first">Fail first attempt</option>
            <option value="down">Reject all</option>
          </select>
        </label>
      </div>
      {error && (
        <div role="alert">
          {error}
          {failed && <button onClick={reset}>Reset queue</button>}
        </div>
      )}
      <div className="live-note">{lesson(data)}</div>
      <QueueTrends samples={samples} />
      <ScaleDecision data={data} />
      <div className="transfer">
        <AnimatedDiagram
          lab={lab}
          frame={frame}
          open={open}
          pool={{ expanded, toggle: () => setExpanded(!expanded) }}
        />
        <div className="backlog">
          <div className="queue-counts">
            {[
              ['Queued', ready.length],
              ['Locked', held],
              ['Backoff', delayed.length],
              ['Sent', sent],
              ['Dead', dead],
            ].map(([label, n]) => (
              <span key={label}>
                <b>{n}</b>
                {label}
              </span>
            ))}
          </div>
          {!waiting.length && (
            <div className="queue-jobs">
              <span>
                {held ? 'All remaining jobs are locked.' : 'Queue empty. Add more orders above.'}
              </span>
            </div>
          )}
          {[ready, delayed].map(
            (jobs, i) =>
              jobs.length > 0 && (
                <div key={i} className="queue-jobs">
                  <span>{i ? 'Retry in' : 'Up next'}</span>
                  {jobs.map((j) => {
                    const wait = sec(j.available_at * 1000 - now)
                    return (
                      <button
                        className={wait ? 'delayed' : j.attempts ? 'retry-ready' : ''}
                        aria-pressed={order === j.order_id}
                        key={j.id}
                        onClick={() => setOrder(order === j.order_id ? 0 : j.order_id)}
                        title={`Trace order #${j.order_id} · job ${j.id} · attempt ${j.attempts + 1}`}
                      >
                        #{j.order_id}
                        {!!j.attempts && (
                          <>
                            <Timer size={12} />
                            {wait ? wait + 's' : 'retry'}
                          </>
                        )}
                      </button>
                    )
                  })}
                </div>
              ),
          )}
        </div>
        <section className="pool-panel" aria-label="Individual workers">
          <div className="pool-head">
            <button
              className="pool-toggle"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              <ChevronDown />
              Workers <span>{held} locked</span>
            </button>
            <button
              className="pool-info"
              aria-label="Worker pool details"
              onClick={() => open('node', 2)}
            >
              <Info />
            </button>
            <p>
              {workers.some((w) => w.phase === 'Offline')
                ? 'A replacement starts after 3 seconds. Released jobs are eligible now.'
                : workers.some((w) => w.phase === 'Published')
                  ? 'Kill a published worker to test duplicate delivery.'
                  : 'Each worker locks one row until commit or a crash.'}
            </p>
          </div>
          {expanded && !!workers.length && (
            <div className="worker-grid" style={{ '--slots': Math.min(3, workers.length) }}>
              {workers.map((w) => (
                <Worker
                  key={w.name}
                  worker={w}
                  now={now}
                  kill={kill}
                  disabled={failed}
                  active={!!w.jobId}
                />
              ))}
            </div>
          )}
        </section>
      </div>
      <EventTrace
        key={order}
        events={events}
        Sql={Sql}
        orders={tables.Orders}
        order={order}
        follow={setOrder}
      />
      {sent + dead + waiting.length + held > tables.Orders.length && (
        <div className="retention-note">
          Tables show active orders and recent history. Totals cover the full run.
        </div>
      )}
      <Inspector state={state} history={[]} open={open} tab={tab} setTab={setTab} />
      {panel && (
        <Drawer
          key={panel.kind}
          panel={panel}
          close={() => setPanel(null)}
          open={open}
          state={state}
          history={[]}
          lab={lab}
        />
      )}
    </div>
  )
}
