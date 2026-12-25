import React, { useEffect, useRef, useState } from 'react'
import {
  Activity,
  ArrowRight,
  Check,
  ChevronDown,
  Cpu,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Skull,
} from 'lucide-react'

import { BrokerMap } from './BrokerMap'

const colors = ['#6343da', '#08796c', '#a24b12', '#3362b8', '#96529a', '#556173']
const tint = (name) => (name ? colors[(Number(name.slice(1)) - 1) % colors.length] : '#72788b')

function PartitionLog({ data, selected, select }) {
  const max = Math.max(1, ...data.partitions.map((p) => p.end))
  const lag = data.partitions.reduce((sum, p) => sum + p.lag, 0)
  const row = data.partitions[selected]
  return (
    <section className="broker-logs">
      <div className="broker-heading">
        <b>
          Topic <code>{data.topic}</code>
        </b>
        <div className="offset-key">
          <span>Committed</span>
          <span>Lag · {lag}</span>
        </div>
      </div>
      <div className="broker-columns broker-labels">
        <span>Partition</span>
        <span>Records</span>
        <span>End</span>
        <span>Commit</span>
        <span>Lag</span>
        <span>Owner</span>
      </div>
      {data.partitions.map((p) => {
        const dead = data.consumers.some((c) => c.name === p.owner && !c.alive)
        return (
          <button
            key={p.partition}
            className="broker-columns partition-row"
            aria-label={'Inspect Kafka partition P' + p.partition}
            aria-expanded={p === row}
            onClick={() => select(p === row ? null : p.partition)}
          >
            <b>P{p.partition}</b>
            <span className="offset-track">
              <i style={{ width: ((p.end - p.lag) / max) * 100 + '%' }} />
              <i style={{ width: (p.lag / max) * 100 + '%' }} />
            </span>
            <span>{p.end}</span>
            <span>{p.committed ?? '—'}</span>
            <strong>{p.lag}</strong>
            <span className="broker-owner" style={{ color: tint(p.owner) }}>
              {dead ? <Skull /> : <Cpu />}
              {p.owner ?? '—'}
            </span>
            <ChevronDown />
          </button>
        )
      })}
      {row && (
        <div className="offset-detail">
          <b>
            P{row.partition} · End {row.end} − committed {row.committed ?? '0 (no commit yet)'} ={' '}
            {row.lag} waiting
          </b>
          <p>
            {row.committed === null
              ? 'A new owner starts at the beginning.'
              : 'After a handoff, the next owner resumes at offset ' + row.committed + '.'}{' '}
            {row.record &&
              'Last observed delivery to ' +
                row.record.consumer +
                ' was order #' +
                row.record.order +
                ' with key ' +
                row.record.key +
                ' at offset ' +
                row.record.offset +
                '. Delivery can happen before the offset is committed.'}
          </p>
        </div>
      )}
    </section>
  )
}

function lesson(data) {
  const dead = data.consumers.find((c) => !c.alive)
  const active = data.consumers.filter((c) => c.alive)
  const peak = data.partitions[0]
  if (dead)
    return [
      dead.name + ' stopped sending heartbeats',
      'Kafka can still list the old owner until its seven-second session expires. Watch its commits stop and look for a new owner in the group history.',
    ]
  if (!active.length)
    return [
      'No consumers are running',
      'The topic keeps accepting orders. Add a consumer to resume from the group’s committed offsets.',
    ]
  if (data.state !== 'Stable' || active.some((c) => !c.joined))
    return [
      'Kafka is assigning partitions',
      'Consumers join the group and agree on ownership. Commits can pause during a rebalance. Watch the owner column settle.',
    ]
  if (active.length > 4)
    return [
      'Every partition already has an owner',
      'Extra consumers stay idle. Kill a consumer that owns a partition and watch the group redistribute work.',
    ]
  if (!data.remaining)
    return [
      'The producer is paused',
      'Watch commits catch up to the end of each partition. Send 11 orders to see one batch, or start another 30-second sale.',
    ]
  if (data.split)
    return [
      'New Blue orders use four keys',
      'The producer sends two Blue orders to each partition per batch. The old backlog stays in P0. With four consumers, watch whether its lag falls.',
    ]
  return [
    'Blue orders concentrate on P0',
    'Eight of every eleven orders go to P0. Only ' +
      peak.owner +
      ' can read it in this group. ' +
      (active.length < 4
        ? 'Add consumers until each owns one partition.'
        : 'Try a fifth consumer, then split Blue to share new orders.') +
      ' Each handler takes 250 ms.',
  ]
}

export function KafkaLab({ post, onStatus, replication }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [selected, select] = useState(null)
  const [routing, setRouting] = useState(null)
  const [reset, restart] = useState(0)
  const send = useRef()
  useEffect(() => {
    let id,
      timer,
      closed = false,
      pending = Promise.resolve()
    setData(null)
    setError('')
    setNotice('')
    select(null)
    setRouting(null)
    onStatus('Connecting to Kafka…')
    // Queue user actions behind an in-flight sample. Never overlap broker reads.
    function request(action, consumer) {
      clearTimeout(timer)
      const interactive = action !== 'read'
      if (interactive) {
        setBusy(true)
        setNotice('')
      }
      pending = pending.then(async () => {
        if (closed) return
        clearTimeout(timer)
        try {
          const target = typeof consumer === 'number' ? { broker: consumer } : { consumer }
          const next = await post('kafka', { id, action, ...target })
          id = next.id
          if (closed) return
          setData(next)
          if (action === 'split' || action === 'product') setRouting(null)
          onStatus('Kafka connected')
          timer = setTimeout(() => request('read'), 800)
        } catch (e) {
          if (!closed) {
            if (e.status === 409 && id) {
              setNotice(e.message)
              timer = setTimeout(() => request('read'), 800)
              return
            }
            setError(e.message)
            onStatus('Kafka disconnected')
          }
        } finally {
          if (!closed && interactive) setBusy(false)
        }
      })
    }
    send.current = request
    request('start')
    const close = () => {
      if (closed) return
      closed = true
      clearTimeout(timer)
      pending.finally(() => {
        if (id) post('close', { id }, true).catch(() => {})
      })
    }
    window.addEventListener('pagehide', close)
    return () => {
      window.removeEventListener('pagehide', close)
      close()
    }
  }, [reset, post, onStatus])
  if (error || !data)
    return (
      <section className="panel kafka-placeholder">
        <Activity />
        {error ? (
          <>
            <h2>Kafka lab unavailable</h2>
            <p>{error}</p>
            <p>From the project directory, start the three brokers alongside the app.</p>
            <code>docker compose --profile kafka up -d --build --wait</code>
            <button className="btn" onClick={() => restart((n) => n + 1)}>
              Reconnect
            </button>
          </>
        ) : (
          <p>Creating a four-partition topic and joining two consumers…</p>
        )}
      </section>
    )
  const running = data.remaining > 0
  const live = data.consumers.filter((c) => c.alive)
  const [title, body] = lesson(data)
  return (
    <div className="kafka-lab">
      <section className="panel">
        <div className="broker-toolbar">
          <button
            className="btn primary"
            disabled={busy}
            onClick={() => send.current(running ? 'pause' : 'stream')}
          >
            {running ? <Pause /> : <Play />}
            {running ? 'Pause orders' : 'Start stream'}
          </button>
          <button className="btn" disabled={busy || running} onClick={() => send.current('burst')}>
            Send 11
          </button>
          <label>
            <input
              type="checkbox"
              checked={routing ?? data.split}
              disabled={busy}
              onChange={(e) => {
                setRouting(e.target.checked)
                send.current(e.target.checked ? 'split' : 'product')
              }}
            />
            Split Blue
          </label>
          <span>{running ? data.remaining + ' batches left · 11/s' : 'Orders paused'}</span>
          <button
            className="broker-reset"
            disabled={busy || !data.cluster.ready}
            onClick={() => restart((n) => n + 1)}
          >
            <RotateCcw />
            Reset
          </button>
        </div>
        {notice && <div className="offset-warning">{notice}</div>}
        {data.offsetsStale && (
          <div className="offset-warning">
            Refreshing offsets during failover. Counts show the last sample.
          </div>
        )}
        {replication ? (
          <BrokerMap data={data} busy={busy} command={send.current} />
        ) : (
          <>
            <PartitionLog data={data} selected={selected} select={select} />
            <section className="consumer-group">
              <div className="broker-heading">
                <b>
                  Group <code>{data.group}</code>
                </b>
                <span className={'group-state ' + data.state}>
                  {data.state.replace(/([a-z])([A-Z])/g, '$1 $2')}
                </span>
                <button
                  className="btn"
                  disabled={busy || live.length >= 6}
                  onClick={() => send.current('add')}
                >
                  <Plus />
                  Add consumer
                </button>
              </div>
              <div className="consumer-pool">
                {!data.consumers.length && <p>No members. Records stay in the topic.</p>}
                {data.consumers.map((c) => (
                  <div
                    key={c.name}
                    className={'consumer-item' + (c.alive ? '' : ' stopped')}
                    style={{ '--member': tint(c.name) }}
                  >
                    <b>
                      <Cpu /> {c.name}
                    </b>
                    <span>
                      {!c.alive
                        ? 'Killed · expiring'
                        : !c.joined
                          ? 'Joining…'
                          : data.state !== 'Stable'
                            ? 'Rebalancing'
                            : c.lanes.length
                              ? c.lanes.map((l) => 'P' + l).join(' · ')
                              : 'Idle'}
                    </span>
                    {c.alive && (
                      <button
                        disabled={busy}
                        aria-label={'Kill ' + c.name}
                        onClick={() => send.current('kill', c.name)}
                      >
                        <Skull /> Kill
                      </button>
                    )}
                  </div>
                ))}
              </div>
              {data.lastAssignment && (
                <div className="last-assignment" key={data.lastAssignment}>
                  <span>Last assignment</span> {data.lastAssignment}
                </div>
              )}
            </section>
            <div className="broker-lesson" aria-live="polite">
              <b>{title}</b>
              <p>{body}</p>
            </div>
          </>
        )}
      </section>
      <section className="panel group-history">
        <div className="broker-heading">
          <b>{replication ? 'Cluster history' : 'Group history'}</b>
          <span>Newest first</span>
        </div>
        {data.changes.map(({ at, message }) => (
          <div className="group-event" key={at + message}>
            <time>{new Date(at).toLocaleTimeString()}</time>
            {message.includes('→') ? <ArrowRight /> : <Check />}
            <span>{message}</span>
          </div>
        ))}
      </section>
    </div>
  )
}
