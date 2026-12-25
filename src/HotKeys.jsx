import React, { useState } from 'react'
import { ArrowLeft, Check, ChevronDown, Cpu, ShoppingBag } from 'lucide-react'
import './hotkeys.css'

const colors = { Blue: '#4264e3', Red: '#dc556a', Gold: '#e89823', Mint: '#0b9c88' }
const count = (rows, field) => rows.reduce((sum, row) => sum + row[field], 0)

export function SaleClock({ state }) {
  return (
    <div className="sale-clock">
      <b>
        {state.index > 4 ? 'Replay' : 'Flash sale'} · {state.time}s / 4s
      </b>
      <span>
        {state.tables.Workers.length} workers · {state.index === 6 ? 'Split Blue' : 'By product'}
      </span>
    </div>
  )
}

function Routes({ admitted }) {
  return (
    <svg
      className="sale-routes"
      viewBox="0 0 100 240"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {[0, 1, 2, 3].map((lane) => {
        const y = 30 + lane * 60
        const path = 'M0 120 C55 120 45 ' + y + ' 100 ' + y
        return (
          <g key={lane}>
            <path
              d={path}
              fill="none"
              stroke="#c3c8dc"
              strokeWidth="1.5"
              strokeDasharray="4 3"
              vectorEffect="non-scaling-stroke"
            />
            {admitted
              .filter((e) => e.lane === lane)
              .map((e, i) => (
                <circle key={e.order_id} r="4" fill={colors[e.product]} opacity="0">
                  <animate
                    attributeName="opacity"
                    values="0;1;1;0"
                    dur="1s"
                    begin={i * 0.16 + 's'}
                  />
                  <animateMotion path={path} dur="1s" begin={i * 0.16 + 's'} />
                </circle>
              ))}
          </g>
        )
      })}
    </svg>
  )
}

function LaneTrace({ events, time, lane, split }) {
  const here = events.filter((e) => e.lane === lane)
  const groups = [
    ['Admitted this second', here.filter((e) => e.admitted_s === time)],
    ['Counted this second', here.filter((e) => e.done_s === time)],
    ['In the buffer', here.filter((e) => e.stage === 'Buffered')],
    ['Waiting upstream', here.filter((e) => e.stage === 'Upstream')],
  ]
  return (
    <div className="lane-trace">
      <b>
        P{lane} ·{' '}
        {Array.from(
          new Set(here.map((e) => (split && e.product === 'Blue' ? 'Blue:' + lane : e.product))),
        ).join(' + ')}
      </b>
      {groups.map(([label, rows]) => (
        <div key={label}>
          <span>{label}</span>
          <div>
            {rows.length
              ? rows.map((e) => (
                  <span
                    key={e.order_id}
                    style={{ '--product': colors[e.product] }}
                    title={e.product + ' · arrived at ' + e.arrived_s + 's'}
                  >
                    #{e.order_id}
                  </span>
                ))
              : 'None'}
          </div>
        </div>
      ))}
    </div>
  )
}

function Lane({ row, incoming, selected, onClick, split }) {
  const { lane, worker, buffered, processed, upstream } = row
  const label = split ? 'Blue:' + lane : incoming[0].product
  return (
    <button
      className={'sale-lane' + (buffered ? ' busy-lane' : '')}
      onClick={onClick}
      aria-expanded={selected}
      aria-label={
        'Inspect P' +
        lane +
        ' · ' +
        row.admitted +
        ' admitted, ' +
        buffered +
        ' buffered, ' +
        upstream +
        ' upstream, ' +
        processed +
        ' counted'
      }
    >
      <span className="lane-name">
        <b>P{lane}</b>
        <small>
          {label}
          {split && lane > 0 ? ' + 1' : ''}
        </small>
      </span>
      <span className="lane-load">
        <b>{row.admitted}</b>
        <span className="incoming-dots">
          {incoming.map((e) => (
            <i
              key={e.order_id}
              title={e.product + ' #' + e.order_id}
              style={{ background: colors[e.product] }}
            />
          ))}
        </span>
      </span>
      <span className="lane-queue">
        <span className="queue-cells">
          {Array.from({ length: 8 }, (_, i) => (
            <i key={i} className={i < buffered ? 'filled' : ''} />
          ))}
        </span>
        <b>{buffered}/8</b>
      </span>
      <span className="lane-owner">
        <span>
          <Cpu /> W{worker}
        </span>
        <span className="worker-load">
          <span>
            {Array.from({ length: 4 }, (_, i) => (
              <i key={i} className={i < processed ? 'used' : ''} />
            ))}
          </span>
          {processed}/4
        </span>
      </span>
      <ChevronDown className="lane-toggle" />
    </button>
  )
}

export function HotKeys({ state, pause }) {
  const [lane, setLane] = useState(null)
  const { Partitions, Events, Workers, Partials, Totals } = state.tables
  const arrivals = Events.filter((e) => e.arrived_s === state.time)
  const admitted = Events.filter((e) => e.admitted_s === state.time)
  const blocked = count(Partitions, 'upstream')
  const buffered = count(Partitions, 'buffered')
  const blue = Partials.filter((p) => p.product === 'Blue')
  const split = state.index === 6
  const idle = Workers.filter((w) => w.lane == null)
  return (
    <div className="sale-board">
      <div className="sale-map">
        <div className="sale-source">
          <ShoppingBag />
          <b>{arrivals.length} orders/s</b>
          <span>8 Blue · 3 others</span>
          <strong className={blocked ? 'source-held' : ''}>
            {blocked > 0 && <ArrowLeft />}
            {blocked} upstream
          </strong>
          {blocked > 0 && (
            <span className="held-dots" aria-hidden="true">
              {Events.filter((e) => e.stage === 'Upstream').map((e) => (
                <i
                  key={e.order_id}
                  style={{ background: colors[e.product] }}
                  title={'Held #' + e.order_id}
                />
              ))}
            </span>
          )}
        </div>
        <Routes admitted={admitted} key={state.index} />
        <div className="sale-lanes">
          <div className="lane-head">
            <span>Partition</span>
            <span>Admit / s</span>
            <span>Buffer</span>
            <span>Worker · 4/s</span>
          </div>
          {Partitions.map((row) => (
            <Lane
              key={row.lane}
              row={row}
              selected={lane === row.lane}
              incoming={admitted.filter((e) => e.lane === row.lane)}
              split={split}
              onClick={() => {
                pause()
                setLane(lane === row.lane ? null : row.lane)
              }}
            />
          ))}
        </div>
      </div>
      {lane != null && <LaneTrace events={Events} time={state.time} lane={lane} split={split} />}
      {idle.length > 0 && (
        <div className="idle-owners">
          {idle.map((w) => (
            <span key={w.worker}>
              <Cpu />W{w.worker}
            </span>
          ))}
          <b>Idle · no partition to own</b>
        </div>
      )}
      {split && (
        <div className="merged-sales">
          <b>Blue sales</b>
          {blue.map((p, i) => (
            <React.Fragment key={p.lane}>
              {i > 0 && ' + '}
              <span>
                P{p.lane} · {p.orders}
              </span>
            </React.Fragment>
          ))}
          <strong>= {count(blue, 'orders')}</strong>
        </div>
      )}
      <div className="sale-counts" key={state.index}>
        <div>
          <small>Counted</small>
          <b>
            {count(Totals, 'orders')} of {Events.length}
          </b>
        </div>
        <div>
          <small>Throughput</small>
          <b>{count(Partitions, 'processed')} orders/s</b>
        </div>
        <div>
          <small>
            Lag · {buffered} buffered + {blocked} upstream
          </small>
          <b>{buffered + blocked} pending</b>
        </div>
      </div>
    </div>
  )
}

export function SaleComparison({ history, state, review, busy }) {
  return (
    <div className="sale-comparison">
      <b>Same 44 orders</b>
      {history.slice(3).map((s) => {
        const lag = s.tables.Events.length - count(s.tables.Totals, 'orders')
        return (
          <button
            key={s.index}
            aria-pressed={state.index === s.index}
            disabled={busy}
            onClick={() => review(s.index)}
          >
            <span>{s.index === 6 ? 'Split key · 4' : s.tables.Workers.length} workers</span>
            <strong>
              {!lag && <Check />}
              {lag} pending
            </strong>
          </button>
        )
      })}
    </div>
  )
}
