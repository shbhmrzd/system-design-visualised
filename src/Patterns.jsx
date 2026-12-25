import React from 'react'
import {
  ArrowRight,
  Check,
  X,
  Inbox,
  Eye,
  Clock3,
  Database,
  Users,
  ShoppingBag,
} from 'lucide-react'
import { labs } from './labs'
import './patterns.css'

const accepted = (rows) => rows.filter((r) => r.status === 200).length

// Compare outcomes from completed runs. In the isolation lab the interesting
// read happens before commit, when the two snapshots can still disagree.
export function resultOf(slug, { tables: t }) {
  switch (slug) {
    case 'aggregation':
      return (
        '$' +
        t.Dashboard[0].total +
        ' shown · $' +
        t['Late sales'].reduce((a, b) => a + b.dollars, 0) +
        ' aside'
      )
    case 'fanout':
      return t.Feed.length + ' feed writes · ' + t.Views.length + ' views'
    case 'stampede':
      return t['Origin reads'].length === 1
        ? '1 product lookup'
        : t['Origin reads'].length + ' product lookups'
    case 'consumer':
      return '$' + t.Accounts[0].balance + ' credited'
    case 'limiting':
      return accepted(t.Requests) + ' of ' + t.Requests.length + ' reached the API'
    case 'isolation':
      return t.Reads.filter((r) => r.actor === 'Session A')[1].units + ' on the second read'
    case 'optimistic':
      return t.Inventory[0].units + ' pairs left'
    case 'election':
      return t.Locks.length ? 'Node B holds the lock' : 'Key free after B’s statement'
  }
}

function Bursts({ requests }) {
  return (
    <div className="bursts">
      {[5, 6, 7].map((second) => {
        const rows = requests.filter((r) => r.at_second === second)
        return (
          <div className={'burst' + (rows.length ? '' : ' upcoming')} key={second}>
            <small>
              {second}s ·{' '}
              {rows.length
                ? accepted(rows)
                  ? 'Allowed'
                  : 'Throttled'
                : second === 7
                  ? 'Retry'
                  : 'Burst'}
            </small>
            <div>
              {rows.length ? (
                rows.map(({ id, status }) => {
                  const Icon = status === 200 ? Check : X
                  return (
                    <span
                      className={status === 200 ? 'allowed' : 'denied'}
                      key={id}
                      title={status === 200 ? 'Allowed' : 'Too many requests'}
                    >
                      <Icon />
                      {status}
                    </span>
                  )
                })
              ) : (
                <em>{second === 7 ? '1 request' : '3 requests'}</em>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}

function proof(slug, { tables: t, trace }) {
  switch (slug) {
    case 'consumer':
      return [
        ['Refund ID', t.Deliveries.at(-1)?.message_id ?? 'm-42'],
        ['Receipts saved', t.Receipts.length],
        ['Store credit', '$' + t.Accounts[0].balance],
      ]
    case 'isolation': {
      const reads = t.Reads.filter((r) => r.actor === 'Session A')
      return [
        ['Report summary', reads[0].units + ' pairs'],
        ['Detail page', reads[1] ? reads[1].units + ' pairs' : 'Not read yet'],
        ['Committed stock', t.Inventory[0].units + ' pairs'],
      ]
    }
    case 'optimistic': {
      const lastWrite = trace.find((q) => q.command === 'UPDATE')
      return [
        ['Stock remaining', t.Inventory[0].units + ' pairs'],
        ['Saved version', 'v' + t.Inventory[0].version],
        [
          lastWrite ? lastWrite.actor + ' updated' : 'Both buyers read',
          lastWrite ? (lastWrite.rowCount === 1 ? '1 row' : '0 rows') : 'v' + t.Reads[0].version,
        ],
      ]
    }
    case 'election': {
      const bid = trace.find((q) => q.command === 'INSERT')?.rows[0]
      return [
        ['Report key', '42'],
        [
          bid ? bid.candidate + ' bid' : 'Node A',
          bid
            ? bid.acquired
              ? 'Acquired'
              : 'Declined'
            : trace.some((q) => q.rows[0]?.terminated)
              ? 'Disconnected'
              : 'Committed',
        ],
        ['Locks still held', t.Locks.length],
      ]
    }
  }
}

function SalesStream({ state }) {
  const { tables, scenario } = state
  const arrivals = tables.Arrivals
  const late = tables['Late sales']
  const sales = arrivals.reduce((sum, a) => sum + (a.dollars ?? 0), 0)
  const grace = scenario === 'grace'
  const mark = arrivals.findLast((a) => a.watermark_s)?.watermark_s ?? 0
  const phases = grace
    ? ['Collect · 0–10s', 'Revise · 10–15s', 'Clear at 15s']
    : ['Collect · 0–10s', 'Clear at 10s']
  const phase = mark < 10 ? 0 : grace && mark >= 15 ? 2 : 1
  const aside = late.reduce((sum, a) => sum + a.dollars, 0)
  return (
    <div className="experiment-strip">
      <div className="window-phases" aria-label="Window lifetime">
        {phases.map((name, i) => (
          <span key={name} aria-current={i === phase ? 'step' : undefined}>
            {name}
          </span>
        ))}
      </div>
      <div className="strip-caption">
        <b>Arrival order</b>
        <span>
          ${sales} received · ${aside} set aside
        </span>
      </div>
      <div className="evidence-tiles sales-tiles">
        {Array.from({ length: state.steps.length }, (_, i) => {
          const row = arrivals[i]
          if (!row)
            return (
              <div key={'future' + i} className="queued">
                #{i + 1}
              </div>
            )
          const marker = row.watermark_s
          const color = row.outcome === 'Side output' ? 'amber' : marker ? 'purple' : 'mint'
          return (
            <div className={color} key={row.id}>
              <b>
                {marker ? (
                  <>
                    <Clock3 /> {marker}s
                  </>
                ) : (
                  <>
                    ${row.dollars} · {row.event_s}s
                  </>
                )}
              </b>
              <span>{marker ? 'Watermark' : row.outcome}</span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function Inboxes({ tables }) {
  const { Feed, Followers, Views } = tables
  const unused = Feed.filter((f) => !Views.some((v) => v.reader === f.reader))
  return (
    <div className="experiment-strip">
      <div className="strip-caption">
        <b>Follower feeds</b>
        <span>{unused.length} unread pointers</span>
      </div>
      <div className="evidence-tiles inbox-tiles">
        {Followers.map(({ reader }, i) => {
          const saved = Feed.find((f) => f.reader === reader)
          const seen = Views.find((v) => v.reader === reader)
          const Icon = seen ? Eye : Inbox
          return (
            <div key={reader} className={seen ? 'mint' : saved ? 'purple' : ''}>
              <b>{reader}</b>
              <span
                key={seen ? 'open' : saved ? 'saved' : 'empty'}
                style={{ animationDelay: saved && !seen ? i * 55 + 'ms' : '0ms' }}
              >
                <Icon />
                {seen ? 'Seen' : saved ? '#' + saved.post_id : 'Empty'}
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function PriceRequests({ state }) {
  const { Requests } = state.tables
  return (
    <div className="experiment-strip">
      <div className="strip-caption">
        <b>Price requests · {state.time}s</b>
        <span>{Requests.filter((r) => r.price).length} served</span>
      </div>
      <div className="evidence-tiles price-tiles">
        {Array.from({ length: 7 }, (_, i) => {
          const r = Requests[i]
          const hit = r?.result === 'Hit'
          const joining = state.scenario === 'shared' && i > 0 && !hit
          const Icon = hit ? Check : joining ? Users : Database
          return (
            <div
              key={i}
              className={!r ? 'queued' : !r.price ? 'amber' : hit || joining ? 'mint' : 'purple'}
            >
              <b>
                <ShoppingBag /> {r?.price ? '$' + r.price : '#' + (i + 1)}
              </b>
              <span key={r?.result}>
                {!r ? (
                  'Waiting'
                ) : !r.price ? (
                  'Miss'
                ) : (
                  <>
                    <Icon />
                    {hit ? 'Hit' : joining ? 'Shared' : 'DB'}
                  </>
                )}
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export function PatternEvidence({ slug, state }) {
  if (slug === 'aggregation') return <SalesStream state={state} />
  if (slug === 'fanout') return <Inboxes tables={state.tables} />
  if (slug === 'stampede') return <PriceRequests state={state} />
  if (slug === 'limiting') return <Bursts requests={state.tables.Requests} />
  return (
    <div className="pattern-facts" key={state.index}>
      {proof(slug, state).map(([label, value]) => (
        <div key={label}>
          <small>{label}</small>
          <b>{value}</b>
        </div>
      ))}
    </div>
  )
}

export function PatternComparison({ slug, state, results = {}, busy, compare }) {
  const other = Object.keys(state.scenarios).find((id) => id !== state.scenario && id !== 'compare')
  const next = Object.keys(labs)[Object.keys(labs).indexOf(slug) + 1]
  return (
    <div className="pattern-results">
      {Object.entries(state.scenarios).map(
        ([id, label]) =>
          results[id] && (
            <div key={id}>
              <small>{label}</small>
              <b>{results[id]}</b>
            </div>
          ),
      )}
      {!results[other] ? (
        <button className="btn" disabled={busy} onClick={() => compare(other)}>
          Compare with {state.scenarios[other]} <ArrowRight size={15} />
        </button>
      ) : (
        next && (
          <a href={'#' + next}>
            Next · {labs[next].title} <ArrowRight size={15} />
          </a>
        )
      )}
    </div>
  )
}
