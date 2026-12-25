import React, { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  ChevronLeft,
  ChevronDown,
  ChevronRight,
  Code2,
  Database,
  LockKeyhole,
  LockKeyholeOpen,
  Pause,
  Play,
  RotateCcw,
  TriangleAlert,
} from 'lucide-react'
import { WorkerPool } from './WorkerPool'
import { Illustration } from './Art'
import './flow.css'

// A handoff can contain a whole transaction. Only advancing past the final
// handoff asks the server for another step. Replaying a frame never sends SQL.
export function usePlayback(state, playing, play, busy, next) {
  const [position, setPosition] = useState({ index: 0, cycle: 0 })
  const [paused, setPaused] = useState(false)
  const held = useRef(0)
  const frames = state?.frames ?? []
  const index = position.step === state ? position.index : 0
  const frame = frames[index]
  const key = [state?.id, state?.index, index, position.cycle].join('-')
  const latestNext = useRef()
  latestNext.current = next
  const hasNext = index + 1 < frames.length
  const duration = playing === 'claim' ? 2300 : frames.length > 1 ? 4400 : 7500

  function seek(i = 0, freeze = false) {
    setPosition((prev) => ({ step: state, index: i, cycle: prev.cycle + 1 }))
    setPaused(freeze)
  }
  function pause() {
    play(false)
    setPaused(true)
  }
  useEffect(() => {
    held.current = 0
  }, [key])
  useEffect(() => {
    if (!frame || busy || paused || (!playing && !hasNext)) return
    const started = performance.now()
    const timeout = setTimeout(
      () => {
        if (hasNext) seek(index + 1)
        else latestNext.current()
      },
      Math.max(0, duration - held.current),
    )
    return () => {
      clearTimeout(timeout)
      held.current += performance.now() - started
    }
  }, [key, paused, playing, busy])
  return { key, frame, index, paused, seek, pause, resume: () => setPaused(false) }
}

function packetText({ action, payload, from }) {
  if (action === 'Disconnect')
    return from.startsWith('Worker ') ? 'W' + from.slice(-1) + ' offline' : 'Offline'
  if (action === 'Rejected') return 'Rejected'
  if (action === 'Timeout') return 'Timeout'
  if (action === 'Poll') return 'Poll'
  if (payload.order_ids)
    return payload.order_ids.length === 1
      ? '#' + payload.order_ids[0]
      : payload.order_ids.length + ' orders'
  if (action === 'Mark sent' || action === 'Record failure') return 'Job ' + payload.job_id
  return '#' + payload.order_id
}

const component = (actor) => (actor.startsWith('Worker ') ? 'Worker pool' : actor)
export function AnimatedDiagram({ lab, frame, open, pool }) {
  const find = (name) => lab.nodes.findIndex(([, label]) => label === component(name))
  const from = frame.idle ? -1 : find(frame.from)
  const to = frame.idle ? -1 : find(frame.to)
  const stopped = frame.action === 'Disconnect'
  const backwards = from > to
  const packets = frame.packets ?? [frame]
  return (
    <div className={'diagram moving ' + (lab.nodes.length === 5 ? 'five' : '')}>
      {lab.nodes.map(([type, label], i) => {
        const source = i === from
        const target = i === to
        const linked = i === Math.min(from, to) && from !== to
        const reverse = linked ? backwards : lab.reverse?.includes(i)
        return (
          <div className="station" key={label}>
            <button
              className={[
                'device',
                source ? 'source' : '',
                target ? 'target' : '',
                source && stopped && type !== 'pool' ? 'stopped' : '',
              ].join(' ')}
              aria-expanded={type === 'pool' ? pool.expanded : undefined}
              onClick={type === 'pool' ? pool.toggle : () => open('node', i)}
            >
              <Illustration type={type} frame={frame} />
              {type === 'pool' ? (
                <strong className="pool-label">
                  {label}
                  <ChevronDown />
                </strong>
              ) : (
                <strong>{label}</strong>
              )}
              <small>{frame.stats[i]}</small>
            </button>
            {lab.edges[i] && (
              <div className={'link ' + (reverse ? 'reverse ' : '') + (linked ? 'flow' : '')}>
                <span>{linked ? frame.action : lab.edges[i]}</span>
                <div className="wire" />
                <ChevronRight size={14} />
              </div>
            )}
            {packets
              .filter((p) => find(p.from) === i)
              .map((packet) => {
                const interrupted = packet.action === 'Disconnect'
                const failed =
                  interrupted ||
                  ['Rejected', 'Timeout', 'Rollback', 'Record failure'].includes(packet.action)
                return (
                  <div
                    key={packet.seq ?? 'step'}
                    aria-hidden="true"
                    className={'packet ' + (interrupted ? 'interrupted' : failed ? 'rejected' : '')}
                    style={{ '--end': (find(packet.to) - i) * 100 + 50 + '%' }}
                  >
                    {failed ? <TriangleAlert size={12} /> : <span />}
                    {packetText(packet)}
                  </div>
                )
              })}
          </div>
        )
      })}
    </div>
  )
}

const value = (v) => (v === null ? 'NULL' : String(v))
function Delta({ change }) {
  const { table, key, id, previous, row, fields } = change
  const names = fields.filter((k) => k !== key && (previous || row[k] !== null))
  return (
    <div className="delta">
      <div>
        <b className={previous ? 'edit' : ''}>{previous ? 'UPDATE' : 'INSERT'}</b>
        <strong>{table}</strong>
        <span>
          {key} = {id}
        </span>
      </div>
      <div className="diff-fields">
        {names.map((k) => (
          <span key={k}>
            <span>{k}</span>
            {previous && (
              <>
                <del>{value(previous[k])}</del>
                <ArrowRight size={13} />
              </>
            )}
            <ins>{value(row[k])}</ins>
          </span>
        ))}
      </div>
    </div>
  )
}
export function TableChanges({ frame }) {
  const { changes, locks, notice } = frame
  return (
    <section className="changes">
      <h4>
        <Database />
        Table changes{' '}
        <small>
          {changes.length === 0
            ? 'No rows changed'
            : changes.length + ' ' + (changes.length === 1 ? 'row' : 'rows')}
        </small>
      </h4>
      <div className="diff-list">
        {changes.map((change) => (
          <Delta key={change.table + change.id} change={change} />
        ))}
        {locks.map((lock) => (
          <div key={lock.id} className="lock-note">
            {lock.after ? <LockKeyhole /> : <LockKeyholeOpen />}
            <span>
              {lock.after
                ? `${lock.after} locked jobs.id = ${lock.id}. The stored status is unchanged.`
                : `${lock.before} released the lock on jobs.id = ${lock.id}.`}
            </span>
          </div>
        ))}
        {notice && <p>{notice}</p>}
      </div>
    </section>
  )
}

export function Statements({ queries, Sql }) {
  return (
    <section className="executed">
      <h4>
        <Code2 />
        Executed SQL{' '}
        <small>
          {queries.length} {queries.length === 1 ? 'statement' : 'statements'}
        </small>
      </h4>
      {!queries.length && (
        <p className="no-query">
          The lab injects a broker rejection here. No SQL runs until the worker handles the failure.
        </p>
      )}
      <div className="query-list">
        {queries.map((q, i) => (
          <div className="statement" key={i} style={{ '--at': 0.26 + i * 0.46 + 's' }}>
            <Sql sql={q.sql} compact />
            {q.params.length > 0 && (
              <div className="bindings">
                {q.params.map((p, j) => (
                  <span key={j}>
                    ${j + 1} = {JSON.stringify(p)}
                  </span>
                ))}
              </div>
            )}
            {q.error && (
              <span className="statement-error">
                {q.command} · {q.error}
              </span>
            )}
          </div>
        ))}
      </div>
    </section>
  )
}

export function Flow({ state, lab, open, playback, Sql, pool }) {
  const { frame, paused, seek, index, pause, resume } = playback
  const { from, to, payload, start, end } = frame
  const multi = state.frames.length > 1
  return (
    <div className="transfer" data-paused={paused}>
      <div
        key={playback.key}
        style={{ '--result': Math.max(1.25, 0.26 + 0.46 * (end - start)) + 0.12 + 's' }}
      >
        <AnimatedDiagram lab={lab} frame={frame} open={open} pool={pool} />
        {frame.workers && lab.nodes.some((n) => n[0] === 'pool') && (
          <WorkerPool
            {...pool}
            frame={frame}
            scenario={state.scenario}
            details={() => open('node', 2)}
          />
        )}
        <div className="handoff">
          <div className="route">
            <b>{from}</b>
            {from === to ? (
              <span className="failed">Session ended</span>
            ) : (
              <>
                <ArrowRight />
                <b>{to}</b>
              </>
            )}
          </div>
          <div className="data-values">
            {Object.entries(payload).map(([field, v]) => (
              <span key={field}>
                {field} <strong>{Array.isArray(v) ? v.join(', ') : value(v)}</strong>
              </span>
            ))}
          </div>
          <div className="animation-controls">
            {multi && (
              <>
                <span className="handoff-label">Handoff</span>
                <button
                  aria-label="Previous handoff"
                  disabled={!index}
                  onClick={() => {
                    pause()
                    seek(index - 1, true)
                  }}
                >
                  <ChevronLeft />
                </button>
                <small>
                  {index + 1} / {state.frames.length}
                </small>
                <button
                  aria-label="Next handoff"
                  disabled={index === state.frames.length - 1}
                  onClick={() => {
                    pause()
                    seek(index + 1, true)
                  }}
                >
                  <ChevronRight />
                </button>
              </>
            )}
            <button
              title={paused ? 'Resume animation' : 'Pause animation'}
              aria-label={paused ? 'Resume animation' : 'Pause animation'}
              onClick={paused ? resume : pause}
            >
              {paused ? <Play /> : <Pause />}
            </button>
            <button
              title="Replay this step without running SQL"
              aria-label="Replay animation"
              onClick={() => seek()}
            >
              <RotateCcw />
            </button>
          </div>
        </div>
        <div className="evidence">
          <Statements queries={state.trace.slice(start, end)} Sql={Sql} />
          <TableChanges frame={frame} />
        </div>
      </div>
    </div>
  )
}
