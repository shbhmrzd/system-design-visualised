import React from 'react'
import { ChevronDown, Cpu, Info, LockKeyhole, Power, Play, Users } from 'lucide-react'
import './workers.css'

export function Worker({ worker, active, kill, disabled, now }) {
  const { name, phase, jobId, orderId, pid, released } = worker
  const remaining = Math.max(0, (worker.due ?? 0) - (now ?? 0))
  const online = phase !== 'Offline'
  return (
    <div
      className={'worker ' + phase.toLowerCase() + (active ? ' engaged' : '')}
      title={pid ? `PostgreSQL session ${pid}` : undefined}
    >
      <div className="worker-name">
        <Cpu />
        <strong>{name}</strong>
        <span className="phase">
          {phase === 'Processing' && worker.attempt > 1 ? 'Attempt ' + worker.attempt : phase}
        </span>
        {jobId && (
          <button
            className="kill"
            disabled={disabled}
            aria-label={'Kill ' + name}
            title={`Terminate ${name} and release job ${jobId}`}
            onClick={() => kill(worker)}
          >
            <Power />
            Kill
          </button>
        )}
      </div>
      {jobId ? (
        <div className="worker-row">
          <LockKeyhole /> <b>jobs.id = {jobId}</b>
          <span>Order #{orderId}</span>
        </div>
      ) : (
        <div className="worker-row">
          {online
            ? 'No row locked'
            : now != null
              ? `Restart in ${Math.ceil(remaining / 1000)}s`
              : `Released job ${released}`}
        </div>
      )}
      {now != null && (
        <div className="worker-meter">
          {(jobId || !online) && (
            <i style={{ width: Math.min(100, 100 - (remaining / worker.duration) * 100) + '%' }} />
          )}
        </div>
      )}
      {worker.draining && <small>Draining · stops after this job</small>}
    </div>
  )
}

export function WorkerPool({
  frame,
  expanded,
  toggle,
  details,
  kill,
  busy,
  reviewing,
  scenario,
  tryPool,
  recover,
  playing,
}) {
  const { workers, from, to, action } = frame
  const locked = workers.filter((w) => w.jobId).length
  const lost = action === 'Disconnect' && from.startsWith('Worker ')
  const recorded = reviewing || !!frame.tables
  const ready = !busy && !recorded
  let tip = 'Step forward to see a worker claim a row.'
  if (locked) tip = 'Kill a worker to release its lock.'
  if (workers.some((w) => w.phase === 'Published'))
    tip = 'Published jobs are still locked. Killing now risks a duplicate.'
  if (!locked && workers.some((w) => w.pid)) tip = 'No open worker transactions.'
  if (lost)
    tip = `Job ${frame.payload.job_id} is free. ${playing ? 'Watch the surviving workers.' : 'Step forward or run recovery.'}`
  if (lost && !workers.some((w) => w.phase !== 'Offline'))
    tip = 'All workers are offline. The next step starts a replacement.'
  if (recorded)
    tip = reviewing
      ? 'Recorded state. Return to the latest step to kill a worker.'
      : 'Recorded handoff. Controls unlock at the last handoff.'
  return (
    <section className="pool-panel" aria-label="Individual workers">
      <div className="pool-head">
        <button className="pool-toggle" aria-expanded={expanded} onClick={toggle}>
          <ChevronDown />
          Workers <span>{locked} locked</span>
        </button>
        <button className="pool-info" aria-label="Worker pool details" onClick={details}>
          <Info />
        </button>
        <p aria-live="polite">{tip}</p>
        {lost && !playing && !reviewing ? (
          <button className="pool-action" disabled={busy} onClick={recover}>
            <Play />
            Run recovery
          </button>
        ) : (
          scenario !== 'pool' && (
            <button
              className="pool-action"
              disabled={busy}
              title="Start a new run and pause after all three workers claim jobs"
              onClick={tryPool}
            >
              <Users />
              Try 3 workers
            </button>
          )
        )}
      </div>
      {expanded && (
        <div className="worker-grid">
          {workers.map((w) => (
            <Worker
              key={w.name}
              worker={w}
              active={w.name === from || w.name === to}
              kill={kill}
              disabled={!ready}
            />
          ))}
        </div>
      )}
    </section>
  )
}
