import React, { useEffect, useRef, useState } from 'react'
import { Check, X, Minus, Plus, Play, Pause, Send, Code2, Timer, RotateCw } from 'lucide-react'
import './rate.css'

const capacity = 3
const period = 6000
const tokenMs = period / capacity
const allowed = (policy) => policy.responses.filter((r) => r.status === 200).length
const seconds = (ms) => (ms / 1000).toFixed(2) + 's'
const countdown = (ms) => (Math.ceil(ms / 100) / 10).toFixed(1) + 's'
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Coins refill from the bottom. A partial coin isn't spendable. Keep a faint
// outline of each empty slot so the capacity stays visible even at zero.
function Bucket({ value }) {
  return (
    <svg className="quota-art" viewBox="0 0 220 150" aria-hidden="true">
      <defs>
        <linearGradient id="bucket-glass">
          <stop stopColor="#8ddacf" stopOpacity=".65" />
          <stop offset=".18" stopColor="#edfffb" stopOpacity=".8" />
          <stop offset=".78" stopColor="#e1fbf7" stopOpacity=".4" />
          <stop offset="1" stopColor="#68c6bf" stopOpacity=".75" />
        </linearGradient>
        <linearGradient id="token-face" x2=".4" y2="1">
          <stop stopColor="#fff4ad" />
          <stop offset="1" stopColor="#ffca51" />
        </linearGradient>
        <linearGradient id="token-edge">
          <stop stopColor="#d58a0d" />
          <stop offset=".23" stopColor="#ffdf73" />
          <stop offset=".65" stopColor="#f7ac25" />
          <stop offset="1" stopColor="#d97904" />
        </linearGradient>
      </defs>
      <ellipse cx="110" cy="137" rx="68" ry="9" fill="#a6d8d5" opacity=".28" />
      <path
        d="M29 25 Q110 55 191 25 L172 125 C166 145 54 145 48 125Z"
        fill="url(#bucket-glass)"
        stroke="#72bfb9"
        strokeWidth="1.6"
      />
      <ellipse cx="110" cy="25" rx="81" ry="17" fill="#e1f7f4" stroke="#4eafa8" strokeWidth="2" />
      {[0, 1, 2].map((i) => {
        const fill = Math.max(0, Math.min(1, value - i))
        return (
          <g key={i} transform={`translate(110 ${101 - i * 31})`}>
            <ellipse
              rx="53"
              ry="13"
              fill="#95d3c8"
              opacity=".2"
              stroke="#218878"
              strokeDasharray="5 3"
            />
            <clipPath id={'coin-level-' + i}>
              <rect x="-56" width="112" y={30 - 45 * fill} height={45 * fill} />
            </clipPath>
            <g clipPath={'url(#coin-level-' + i + ')'}>
              <path
                d="M-53 0V15 C-53 34 53 34 53 15 V0Z"
                fill="url(#token-edge)"
                stroke="#d88a19"
              />
              <ellipse rx="53" ry="14" fill="url(#token-face)" stroke="#efa52a" strokeWidth="1.5" />
              <ellipse rx="44" ry="10" fill="none" stroke="#e89a19" opacity=".65" />
              <path d="M-11 0L0 -6L11 0L0 6Z" fill="#e5a02a" />
            </g>
          </g>
        )
      })}
      <path
        d="M33 29 L51 123 Q55 137 110 137 Q165 137 169 123 L187 29"
        fill="none"
        stroke="#3faca0"
        strokeWidth="2"
      />
      <path d="M40 39L54 112M179 40L171 86" stroke="white" strokeLinecap="round" strokeWidth="4" />
      <path d="M29 25 C29 48 191 48 191 25" stroke="#3aada3" fill="none" strokeWidth="3" />
    </svg>
  )
}

function Window({ value, windowStart }) {
  return (
    <svg className="quota-art" viewBox="0 0 220 150" aria-hidden="true">
      <defs>
        <linearGradient id="permit" x2=".4" y2="1">
          <stop stopColor="#a79afd" />
          <stop offset="1" stopColor="#6645e6" />
        </linearGradient>
      </defs>
      <ellipse cx="110" cy="135" rx="83" ry="9" fill="#c2b7ee" opacity=".3" />
      <rect
        x="19"
        y="18"
        width="182"
        height="117"
        rx="16"
        fill="#e4deff"
        stroke="#b5a7f8"
        strokeWidth="2"
      />
      <rect
        x="19"
        y="13"
        width="182"
        height="117"
        rx="16"
        fill="white"
        stroke="#b5a7f8"
        strokeWidth="2"
      />
      <path d="M19 51V29Q19 13 35 13H185Q201 13 201 29V51Z" fill="#ebe7ff" />
      <g stroke="#9076ec" strokeWidth="6" strokeLinecap="round">
        <path d="M43 8v14M177 8v14" />
      </g>
      <text x="110" y="38" textAnchor="middle" fill="#533ab8" fontSize="15" fontWeight="650">
        {windowStart}s – {windowStart + 6}s
      </text>
      {[0, 1, 2].map((i) => (
        <g key={i} transform={'translate(' + (32 + i * 54) + ' 62)'}>
          <rect
            width="47"
            height="56"
            rx="8"
            fill="#f6f4ff"
            stroke="#c8c1ec"
            strokeDasharray="4 3"
          />
          {i < value && (
            <g className="window-slot" key={windowStart}>
              <rect width="47" height="56" rx="8" fill="url(#permit)" />
              <path
                d="M14 29l7 7 13-16"
                stroke="white"
                strokeWidth="4"
                fill="none"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </g>
          )}
        </g>
      ))}
    </svg>
  )
}

function Policy({ mode, now, last, shown, total }) {
  const fixed = mode === 'fixed'
  const result = last?.[mode]
  const responses = result?.responses.slice(0, shown) ?? []
  const left = responses.at(-1)?.remaining ?? result?.before ?? capacity
  const at = last?.ms ?? 0
  const value = fixed
    ? Math.floor(at / period) === Math.floor(now / period)
      ? left
      : capacity
    : Math.min(capacity, (Math.round(left * tokenMs) + now - at) / tokenMs)
  const full = value === capacity
  const remaining = fixed
    ? period - (now % period)
    : full
      ? 0
      : Math.round((1 - (value % 1)) * tokenMs)
  const progress = fixed ? (now % period) / period : full ? 1 : value % 1
  const spent = responses.filter((r) => r.status === 200).length
  const display = Math.floor((value + 1e-9) * 100) / 100
  return (
    <section className={'policy ' + mode}>
      <h3>{fixed ? 'Fixed window' : 'Token bucket'}</h3>
      <p>{fixed ? '3 slots reset every 6s' : '1 token every 2s, up to 3'}</p>
      <div className="quota-picture">
        {fixed ? (
          <Window value={value} windowStart={Math.floor(now / period) * 6} />
        ) : (
          <Bucket value={value} />
        )}
        {responses.at(-1)?.status === 200 && (
          <i
            key={last.index + '-' + shown}
            className="spend"
            aria-hidden="true"
            style={{ '--lift': Math.floor(left) * 20 + '%' }}
          >
            −1
          </i>
        )}
      </div>
      <div className="quota-meter">
        <strong>
          {display} / 3 {fixed ? 'slots' : 'tokens'}
        </strong>
        <span>
          {fixed
            ? 'Reset in ' + countdown(remaining)
            : full
              ? 'Bucket full'
              : 'Next in ' + countdown(remaining)}
        </span>
      </div>
      <div className="quota-track">
        <i style={{ width: progress * 100 + '%' }} />
      </div>
      <div className="verdicts">
        {last ? (
          result.responses.map(({ status }, i) => {
            const Icon = status === 200 ? Check : X
            return (
              <span
                key={last.index + '-' + i}
                className={i >= shown ? 'waiting' : status === 200 ? 'yes' : 'no'}
                title={'Request ' + (i + 1) + ' · ' + (i >= shown ? 'Waiting' : status)}
              >
                {i < shown && <Icon size={15} />}
              </span>
            )
          })
        ) : (
          <small>Ready for a burst</small>
        )}
      </div>
      <div className="burst-verdict">
        {last ? (
          <>
            <b>{spent} allowed</b> · {responses.length - spent} throttled
          </>
        ) : (
          '3 requests available'
        )}
      </div>
      <small>{total} allowed in total</small>
    </section>
  )
}

function explain(last) {
  if (!last)
    return 'Send three requests, wait two seconds, then send one more. Which policy has room again?'
  const fixed = allowed(last.fixed),
    bucket = allowed(last.bucket)
  if (fixed > bucket)
    return 'The fixed window had more slots available. A reset restores all three at once. The bucket earns just half a token per second.'
  if (bucket > fixed)
    return 'The bucket had earned enough for another request. The fixed counter had no slots left at that instant.'
  if (!fixed)
    return 'Neither policy had room for a whole request. A rejected request leaves any partial token intact.'
  if (last.count > fixed)
    return 'Both policies spent their available allowance. Extra requests got HTTP 429. Watch which one can accept another request first.'
  return 'Both had room for this burst. The window resets all at once, while the bucket refills continuously.'
}

export function RateCompare({ initial, post, Drawer, lab, reset }) {
  const [size, setSize] = useState(3)
  const [now, setNow] = useState(0)
  const [running, setRunning] = useState(true)
  const [busy, setBusy] = useState(false)
  const [demo, setDemo] = useState(false)
  const [error, setError] = useState('')
  const [history, setHistory] = useState([])
  const [shown, setShown] = useState(0)
  const [panel, setPanel] = useState(null)
  const alive = useRef(true)
  const index = useRef(initial.index)
  const totals = useRef({ fixed: 0, bucket: 0 })
  const last = history[0]
  const open = (kind, arg) => setPanel({ kind, arg })
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  // Freeze lab time while revealing simultaneous decisions in request order.
  // Between bursts, the displayed refill is a projection of the last SQL balance.
  useEffect(() => {
    if (!running || busy || panel || error) return
    const started = performance.now()
    const base = now
    const timer = setInterval(
      () => setNow(base + Math.floor((performance.now() - started) / 10) * 10),
      40,
    )
    return () => clearInterval(timer)
  }, [running, busy, panel, error])
  async function send(ms, count) {
    setNow(ms)
    const event = await post('burst', { id: initial.id, index: index.current, ms, count })
    if (!alive.current) return
    index.current = event.index
    setShown(0)
    const withTotals = { ...event, prior: { ...totals.current } }
    setHistory((prev) => [withTotals, ...prev].slice(0, 12))
    for (let i = 1; i <= count; i++) {
      await wait(i <= capacity ? 265 : 90)
      if (!alive.current) return
      setShown(i)
    }
    for (const policy of ['fixed', 'bucket']) totals.current[policy] += allowed(event[policy])
  }
  async function fire(example = false) {
    if (busy || error) return
    setBusy(true)
    setDemo(example)
    try {
      if (!example) await send(now, size)
      else {
        // Jump to a point where both quotas are full, one second before reset.
        const earliest = last ? Math.max(now, last.ms + period) : now
        const start = Math.ceil((earliest + 1000) / period) * period - 1000
        setRunning(false)
        await send(start, 3)
        for (let i = 1; i <= 25; i++) {
          await wait(40)
          if (!alive.current) return
          setNow(start + 40 * i)
        }
        await send(start + 1000, 3)
      }
    } catch (e) {
      if (alive.current) setError(e.message)
    } finally {
      if (alive.current) setBusy(false)
    }
  }
  const locked = busy || !!error
  return (
    <div className="rate-play">
      <div className="rate-tools">
        <div className="burst-buttons">
          <div className="resize-pool">
            Burst
            <div>
              <button
                aria-label="Decrease burst"
                disabled={locked || size === 1}
                onClick={() => setSize(size - 1)}
              >
                <Minus size={15} />
              </button>
              <output aria-label="Burst size">{size}</output>
              <button
                aria-label="Increase burst"
                disabled={locked || size === 10}
                onClick={() => setSize(size + 1)}
              >
                <Plus size={15} />
              </button>
            </div>
          </div>
          <button className="btn primary" disabled={locked} onClick={() => fire()}>
            <Send /> Send burst
          </button>
        </div>
        <div className="clock-buttons">
          <span>
            <Timer size={15} />
            {seconds(now)}
          </span>
          <button className="btn" disabled={locked} onClick={() => setRunning(!running)}>
            {running ? <Pause /> : <Play />}
            {running ? 'Pause' : 'Resume'}
          </button>
          <button
            className="btn"
            disabled={locked}
            onClick={() => {
              setRunning(false)
              setNow(now + 1000)
            }}
          >
            +1s
          </button>
        </div>
      </div>
      {error && (
        <div role="alert">
          {error}
          <button onClick={reset}>Reset</button>
        </div>
      )}
      <div className="policy-pair">
        {['fixed', 'bucket'].map((mode) => (
          <Policy
            key={mode}
            mode={mode}
            now={now}
            last={last}
            shown={shown}
            total={
              last
                ? last.prior[mode] +
                  last[mode].responses.slice(0, shown).filter((r) => r.status === 200).length
                : 0
            }
          />
        ))}
      </div>
      <div className="burst-note">
        <div aria-live="polite">
          <strong>
            {demo
              ? 'Two bursts across a reset'
              : last
                ? `Last burst · ${last.count} at ${seconds(last.ms)}`
                : 'One burst, two policies'}
          </strong>
          <p>
            {demo
              ? busy
                ? 'Sending three requests one second before reset, then three at reset.'
                : now === last?.ms
                  ? 'The window allowed six requests in one second. The bucket allowed three and earned half a token. Advance 1s, then try a burst of one.'
                  : 'Across that reset, the fixed window allowed six requests and the bucket allowed three. Both enforce the same long-run rate.'
              : explain(last)}
          </p>
        </div>
        <button className="btn" disabled={locked} onClick={() => fire(true)}>
          <RotateCw />
          Try boundary
        </button>
      </div>
      <div className="burst-log">
        <h4>
          Burst history <small>Same timestamp for both policies</small>
        </h4>
        {!last ? (
          <p>Send a burst to inspect the decisions and SQL.</p>
        ) : (
          <div>
            <table>
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Sent</th>
                  <th>Fixed window</th>
                  <th>Token bucket</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {history.map((event, i) => (
                  <tr key={event.index} onClick={() => !busy && open('sql', i)}>
                    <td>{seconds(event.ms)}</td>
                    <td>{event.count}</td>
                    {['fixed', 'bucket'].map((mode) => (
                      <td key={mode}>{allowed(event[mode])} allowed</td>
                    ))}
                    <td>
                      <button disabled={busy} aria-label={'Inspect burst ' + (event.index - 1)}>
                        <Code2 size={15} /> SQL
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {panel && (
        <Drawer
          key={panel.kind}
          panel={panel}
          open={open}
          close={() => setPanel(null)}
          lab={lab}
          state={initial}
          history={history.map((event, i) => ({
            ...event,
            index: i + 1,
            steps: history.map((e) => e.count + ' requests at ' + seconds(e.ms)),
            tables: {},
            detail:
              'PostgreSQL refills each policy once at ' +
              event.ms +
              ' ms. Each spend that returns a row uses one whole unit. A spend that returns zero rows means HTTP 429.',
          }))}
        />
      )}
    </div>
  )
}
