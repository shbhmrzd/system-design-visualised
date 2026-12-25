import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Activity,
  ArrowUpRight,
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Clipboard,
  Code2,
  Database,
  Github,
  Map,
  Menu,
  MessagesSquare,
  PanelLeft,
  Pause,
  Play,
  RotateCcw,
  Search,
  StepForward,
  StepBack,
  History,
  Package,
  Table2,
  Terminal,
  X,
  ListTree,
  CircleCheck,
} from 'lucide-react'
import { CheckoutStory, checkoutDiagram, Trace, componentRole, queryNote } from './Checkout'
import { labs, roadmap } from './labs'
import { Illustration } from './Art'
import './styles.css'
import './kafka.css'
import { Flow, usePlayback } from './Flow'
import { PatternEvidence, PatternComparison, resultOf } from './Patterns'
import { KafkaLab } from './KafkaLab'
import { HotKeys, SaleClock, SaleComparison } from './HotKeys'
import { RateCompare } from './RateCompare'
import { LiveQueue } from './LiveQueue'

const repo = 'https://github.com/shbhmrzd/system-design-visualised'
const replicationRoute = () => location.hash === '#hotkeys/replication'
const kafkaRoute = () => location.hash === '#hotkeys/kafka' || replicationRoute()
const labKey = () =>
  kafkaRoute()
    ? 'hotkeys'
    : Object.hasOwn(labs, location.hash.slice(1))
      ? location.hash.slice(1)
      : 'outbox'
async function post(action, data, keepalive = false) {
  const response = await fetch('/api/' + action, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    keepalive,
  })
  const result = await response.json()
  if (!response.ok) throw Object.assign(Error(result.error), { status: response.status })
  return result
}

function Sidebar({ slug, open, close }) {
  const [filter, setFilter] = useState('')
  const search = useRef()
  useEffect(() => {
    function focus(e) {
      if (
        e.key === '/' &&
        document.activeElement.tagName !== 'INPUT' &&
        !document.querySelector('dialog[open]') &&
        search.current.offsetWidth
      ) {
        e.preventDefault()
        search.current.focus()
      }
      if (e.key === 'Escape') {
        setFilter('')
        search.current.blur()
        close()
      }
    }
    window.addEventListener('keydown', focus)
    return () => window.removeEventListener('keydown', focus)
  }, [])
  const matches = Object.entries(labs).filter(([, lab]) =>
    lab.title.toLowerCase().includes(filter.toLowerCase().trim()),
  )
  return (
    <aside>
      <label className="search">
        <Search size={16} />
        <input
          placeholder="Search labs"
          ref={search}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        {filter ? (
          <button aria-label="Clear search" onClick={() => setFilter('')}>
            <X size={15} />
          </button>
        ) : (
          <kbd>/</kbd>
        )}
      </label>
      <nav>
        {!matches.length && <p className="muted">No matching labs</p>}
        {Array.from(new Set(matches.map(([, l]) => l.group))).map((group) => (
          <section key={group}>
            <h3>{group}</h3>
            {matches
              .filter(([, l]) => l.group === group)
              .map(([key, l]) => (
                <a
                  key={key}
                  href={'#' + key}
                  aria-current={key === slug ? 'page' : undefined}
                  onClick={() => {
                    setFilter('')
                    close()
                  }}
                >
                  <l.icon />
                  {l.title}
                </a>
              ))}
          </section>
        ))}
      </nav>
      <div className="utility">
        <button onClick={() => open('roadmap')}>
          <Map />
          Lab roadmap
        </button>
        <button onClick={() => open('setup')}>
          <Terminal />
          Local setup
        </button>
      </div>
    </aside>
  )
}

function Diagram({ lab, state, open }) {
  const show = !!state
  return (
    <div className={'diagram ' + (lab.nodes.length === 5 ? 'five' : '')}>
      {lab.nodes.map(([type, label, desc], i) => (
        <div className="station" key={label}>
          <button
            className={'device ' + (show && state.active.includes(i) ? 'active' : '')}
            onClick={() => open('node', i)}
          >
            <Illustration type={type} />
            <strong>{label}</strong>
            <small>{show ? state.stats[i] : desc}</small>
          </button>
          {lab.edges[i] && (
            <div
              className={
                'link ' +
                (lab.reverse?.includes(i) ? 'reverse ' : '') +
                (show && state.active.includes(i) && state.active.includes(i + 1) ? 'flow' : '')
              }
            >
              <span>{lab.edges[i]}</span>
              <div className="wire"></div>
              <ChevronRight size={14} />
            </div>
          )}
        </div>
      ))}
    </div>
  )
}
const tabIcons = {
  Trace: History,
  Reservations: Package,
  Messages: MessagesSquare,
  Orders: ListTree,
  Activity: Activity,
}
function Inspector({ state, history, open, tab, setTab, review, busy }) {
  const tables = state.tables
  const keysForTabs =
    state.scenario === 'live'
      ? Object.keys(tables)
      : tables.Jobs
        ? ['Trace', ...Object.keys(tables)]
        : [...Object.keys(tables), 'Activity']
  const selected = keysForTabs.includes(tab) ? tab : keysForTabs[0]
  const items = tables[selected]
  const keys = items?.length
    ? Object.keys(items[0]).slice(
        0,
        state.scenario === 'live' || state.labKey === 'hotkeys' ? 7 : 6,
      )
    : []
  return (
    <section className="panel inspector">
      <div className="tabs">
        {keysForTabs.map((key) => {
          const Icon = tabIcons[key] || Table2
          return (
            <button
              className={selected === key ? 'chosen' : ''}
              key={key}
              onClick={() => setTab(key)}
            >
              <Icon />
              {key === 'Trace'
                ? 'Order trace'
                : key === 'Jobs'
                  ? 'Jobs table'
                  : key === 'Activity'
                    ? 'Event log'
                    : key}
              {tables[key] && <b>{tables[key].length}</b>}
            </button>
          )
        })}
        <button className="schema" onClick={() => open('schema')}>
          <Database />
          View schema
        </button>
      </div>
      {selected === 'Trace' ? (
        <Trace history={history} state={state} open={open} review={review} busy={busy} />
      ) : selected === 'Activity' ? (
        <div className="log">
          {history.map((h) => (
            <button key={h.index} onClick={() => open('sql', h.index - 1)}>
              <CircleCheck />
              {h.steps[h.index - 1]}
              <span>
                {state.labKey === 'aggregation' ? 'Arrival ' + h.index : 't+' + h.time + 's'} ·{' '}
                {h.trace.length} {h.trace.length === 1 ? 'query' : 'queries'}
              </span>
              <ChevronRight />
            </button>
          ))}
        </div>
      ) : !items.length ? (
        <div className="blank">
          <Table2 />
          No {selected.toLowerCase()} yet
        </div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                {keys.map((k) => (
                  <th key={k}>{k}</th>
                ))}
                <th />
              </tr>
            </thead>
            <tbody>
              {items.map((row, i) => (
                <tr key={i} onClick={() => open('row', { row, selected, i })}>
                  {keys.map((k, j) => (
                    <td key={k}>
                      {j === 0 ? (
                        <button className="row-open" aria-label={'Inspect row ' + (i + 1)}>
                          {row[k]}
                        </button>
                      ) : k === 'status' ? (
                        <span className={'badge ' + row[k]}>{row[k]}</span>
                      ) : row[k] == null ? (
                        <span className="dash">—</span>
                      ) : (
                        String(row[k])
                      )}
                    </td>
                  ))}
                  <td>
                    <ChevronRight size={15} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

function Sql({ sql, compact = false }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="sql">
      {!compact && (
        <button
          aria-label="Copy SQL"
          onClick={async () => {
            await navigator.clipboard.writeText(sql)
            setCopied(true)
            setTimeout(() => setCopied(false), 1400)
          }}
        >
          {copied ? <Check /> : <Clipboard />}
        </button>
      )}
      <pre>
        {sql.split(/(\b[A-Z]{2,}\b|--[^\n]*|'[^']*'|\$\d+)/g).map((v, i) =>
          i % 2 ? (
            <span
              key={i}
              className={v.startsWith("'") ? 'literal' : v.startsWith('--') ? 'comment' : ''}
            >
              {v}
            </span>
          ) : (
            v
          ),
        )}
      </pre>
    </div>
  )
}

function Drawer({ panel, close, open, history, lab, state }) {
  const dialog = useRef()
  const { kind, arg } = panel
  useEffect(() => {
    dialog.current.showModal()
  }, [])
  let heading, content
  if (kind === 'sql') {
    const snap = history[arg] || state
    heading = 'SQL inspector'
    content = (
      <>
        <select
          aria-label="Inspect step"
          value={arg}
          onChange={(e) => open('sql', Number(e.target.value))}
        >
          {history.map((h) => (
            <option key={h.index} value={h.index - 1}>
              {h.index}. {h.steps[h.index - 1]}
            </option>
          ))}
        </select>
        <p>{snap.detail}</p>
        {snap.trace.map((t, i) => (
          <section key={i}>
            <h4>
              {t.actor}
              <span>
                {t.rowCount != null ? `${t.rowCount} row${t.rowCount === 1 ? '' : 's'}` : t.command}
              </span>
            </h4>
            {snap.tables.Jobs && <p className="query-note">{queryNote(t)}</p>}
            <Sql sql={t.sql} />
            {!!t.params.length && (
              <div className="params">
                {t.params.map((p, i) => (
                  <code key={i}>
                    ${i + 1} = {JSON.stringify(p)}
                  </code>
                ))}
              </div>
            )}
            {t.error && <p className="sql-error">{t.error}</p>}
            {!!t.rows?.length && (
              <details>
                <summary>Query result</summary>
                <pre>{JSON.stringify(t.rows, null, 2)}</pre>
              </details>
            )}
          </section>
        ))}
        <button className="btn" onClick={() => open('schema')}>
          <Database />
          View schema
        </button>
      </>
    )
  } else if (kind === 'schema') {
    heading = 'Database schema'
    content = (
      <>
        <p>PostgreSQL created these tables for this run in an isolated schema.</p>
        <code>{state.schema}</code>
        <Sql sql={state.ddl} />
      </>
    )
  } else if (kind === 'row') {
    heading = arg.selected + ' · row ' + (arg.i + 1)
    content = (
      <>
        <dl>
          {Object.entries(arg.row).map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v == null ? 'NULL' : String(v)}</dd>
            </div>
          ))}
        </dl>
        {arg.selected === 'Jobs' && (
          <p>
            The worker and lock status come from live transactions. Next retry uses the lab clock.
            Attempts count committed outcomes.
          </p>
        )}
        {state.scenario !== 'live' && (
          <button className="btn" onClick={() => open('sql', state.index - 1)}>
            <Code2 />
            Inspect SQL
          </button>
        )}
      </>
    )
  } else if (kind === 'node') {
    const [type, name, desc] = lab.nodes[arg]
    heading = name
    const jobs = state?.tables.Jobs
    content = (
      <>
        <h4>
          {desc}
          <span>{state?.stats[arg]}</span>
        </h4>
        <p>{jobs ? componentRole(type, state.scenario) : (lab.roles?.[arg] ?? lab.guide[0][1])}</p>
        {jobs && type === 'pool' && (
          <dl>
            {state.frames.at(-1).workers.map((w) => (
              <div key={w.name}>
                <dt>{w.name}</dt>
                <dd>
                  {w.phase}
                  {w.jobId && ` · job ${w.jobId}`}
                  {w.pid && ` · PID ${w.pid}`}
                </dd>
              </div>
            ))}
          </dl>
        )}
        {state.scenario === 'live' ? (
          <p>Use the live event list to inspect each handoff and its SQL.</p>
        ) : (
          <>
            <h4>Activity</h4>
            {history
              .slice(0, state.index)
              .filter((h) => h.active.includes(arg))
              .map((h) => (
                <button key={h.index} className="inspect" onClick={() => open('sql', h.index - 1)}>
                  {h.steps[h.index - 1]}
                  <ArrowRight />
                </button>
              ))}
            {!history.slice(0, state.index).some((h) => h.active.includes(arg)) && (
              <p>No activity yet. Advance the scenario to see this component in action.</p>
            )}
          </>
        )}
      </>
    )
  } else if (kind === 'setup') {
    heading = 'Local setup'
    content = (
      <>
        <h4>Start with Docker Compose</h4>
        <Sql
          sql={`git clone ${repo}.git
cd system-design-visualised
docker compose up --build`}
        />
        <p>
          Open http://localhost:3000. Compose starts the application and a disposable PostgreSQL
          database.
        </p>
        <h4>Control the experiment</h4>
        <p>
          Step advances one action. Run plays the remaining steps. Opening an inspector pauses
          guided playback. Live queue keeps running while you inspect it. Reset or a scenario change
          creates a fresh schema. Inactive runs expire after 15 minutes.
        </p>
        <h4>Stop the containers</h4>
        <Sql sql="docker compose down" />
        <p>This removes the disposable database and all lab sessions.</p>
      </>
    )
  } else {
    heading = kind === 'guide' ? 'Lab guide' : 'Lab roadmap'
    content = (
      <>
        <h2>{kind === 'guide' ? lab.title : 'Future experiments'}</h2>
        {(kind === 'guide' ? lab.guide : roadmap).map(([title, body]) => (
          <section key={title}>
            <h4>{title}</h4>
            <p>{body}</p>
          </section>
        ))}
      </>
    )
  }
  return (
    <dialog
      ref={dialog}
      aria-label={heading}
      onCancel={close}
      onClick={(e) => {
        if (e.target === dialog.current) close()
      }}
    >
      <article>
        <header>
          {heading}
          <button aria-label="Close" onClick={close}>
            <X />
          </button>
        </header>
        <div className="drawer-content">{content}</div>
      </article>
    </dialog>
  )
}

function App() {
  const [slug, setSlug] = useState(labKey)
  const [kafka, setKafka] = useState(kafkaRoute)
  const [replication, setReplication] = useState(replicationRoute)
  const [brokerStatus, setBrokerStatus] = useState('Connecting to Kafka…')
  const [history, setHistory] = useState([])
  const [cursor, setCursor] = useState(null)
  const [results, setResults] = useState({})
  const latest = history.at(-1)?.labKey === slug ? history.at(-1) : null
  const state = !latest || cursor === null ? latest : history[cursor - 1] || latest
  const reviewing = state !== latest
  const isOutbox = slug === 'outbox'
  const hot = slug === 'hotkeys'
  const lab = isOutbox ? checkoutDiagram(labs.outbox, state) : labs[slug]
  const stage = useRef()
  function review(index) {
    play(false)
    playback.resume()
    setCursor(index === latest.index ? null : index)
    stage.current.scrollIntoView({ block: 'start' })
  }
  function choose(scenario) {
    if (scenario !== state?.scenario || state?.index !== 1) start(scenario)
    else playback.seek()
    stage.current.scrollIntoView({ block: 'start' })
  }
  const [panel, setPanel] = useState(null)
  const [tab, setTab] = useState('')
  const [playing, play] = useState(false)
  const [expanded, setExpanded] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [menu, setMenu] = useState(false)
  const [collapsed, collapse] = useState(false)
  const focusOnStart = useRef(false)
  const current = useRef(null)
  const selectedScenario = useRef()
  const sequence = useRef(0)
  const live = state?.scenario === 'live'
  const comparing = state?.scenario === 'compare'
  const done = state && state.index === state.steps.length

  const playback = usePlayback(state, playing, play, busy, next)
  const frame = playback.frame
  const snapshot = frame?.tables
    ? { ...state, tables: frame.tables, stats: frame.stats, trace: state.trace.slice(0, frame.end) }
    : state
  const visibleHistory =
    snapshot === state ? history : history.map((step) => (step === state ? snapshot : step))

  function open(kind, arg) {
    playback.pause()
    setPanel({ kind, arg })
    setMenu(false)
  }
  async function request(action, options, auto = false) {
    const token = ++sequence.current
    setBusy(true)
    playback.resume()
    setError('')
    if (action === 'start') {
      setCursor(null)
      selectedScenario.current = options.scenario
      setHistory([])
      setTab('')
      play(auto)
    }
    try {
      const next = await post(action, { id: current.current, ...options })
      if (token !== sequence.current) {
        if (action === 'start') post('close', { id: next.id }).catch(() => {})
        return
      }
      current.current = next.id
      next.labKey = slug
      if (!isOutbox && !hot && next.scenario !== 'compare' && next.index === next.steps.length) {
        const result = resultOf(slug, next)
        setResults((prev) => ({ ...prev, [slug]: { ...prev[slug], [next.scenario]: result } }))
      }
      setHistory((prev) => (action === 'start' ? [next] : [...prev, next]))
      if (
        next.index === next.steps.length ||
        (playing === 'claim' && next.frames.at(-1)?.workers?.every((w) => w.jobId))
      )
        play(false)
    } catch (e) {
      if (token === sequence.current) {
        setError(e.message)
        play(false)
      }
    } finally {
      if (token === sequence.current) setBusy(false)
    }
  }
  function kill(worker) {
    if (busy || reviewing || frame.tables || !worker.jobId) return
    playback.pause()
    focusLesson()
    request('kill', { index: state.index, worker: worker.name, jobId: worker.jobId })
  }
  const pool = {
    expanded,
    toggle: () => setExpanded((v) => !v),
    busy,
    reviewing,
    kill,
    playing,
    tryPool: () => {
      focusLesson()
      start('pool', 'claim')
    },
    recover: () => {
      focusLesson()
      playback.resume()
      play(true)
    },
  }
  function start(scenario, auto = false) {
    focusOnStart.current = !!scenario && scenario !== 'compare'
    if (slug === 'limiting' && !scenario) scenario = 'compare'
    if (scenario === 'pool') setExpanded(true)
    request('start', { lab: slug, scenario }, auto)
  }
  useEffect(() => {
    if (focusOnStart.current && state?.index === 1) {
      focusOnStart.current = false
      stage.current.scrollIntoView({ block: 'start' })
    }
  }, [state?.id])
  function focusLesson() {
    if (
      (isOutbox || hot) &&
      stage.current.getBoundingClientRect().bottom > window.innerHeight - 80
    ) {
      stage.current.scrollIntoView({ block: 'start' })
    }
  }
  function next() {
    playback.resume()
    if (reviewing) {
      setCursor(state.index + 1 === latest.index ? null : state.index + 1)
      return
    }
    request('step', { index: state.index })
  }
  useEffect(() => {
    const change = () => {
      setSlug(labKey())
      setKafka(kafkaRoute())
      setReplication(replicationRoute())
      setPanel(null)
      setMenu(false)
      window.scrollTo(0, 0)
    }
    const cleanup = () => {
      if (current.current) post('close', { id: current.current }, true).catch(() => {})
    }
    const restore = (e) => {
      if (e.persisted) location.reload()
    }
    window.addEventListener('hashchange', change)
    window.addEventListener('pagehide', cleanup)
    window.addEventListener('pageshow', restore)
    return () => {
      window.removeEventListener('hashchange', change)
      window.removeEventListener('pagehide', cleanup)
      window.removeEventListener('pageshow', restore)
    }
  }, [])
  useEffect(() => {
    document.title = lab.title + ' · System Design Labs'
    if (kafka) {
      sequence.current++
      play(false)
      setHistory([])
      setBusy(false)
      setError('')
      if (current.current) post('close', { id: current.current }).catch(() => {})
      current.current = null
    } else start()
  }, [slug, kafka])
  useEffect(() => {
    if (!playing || busy || !state || done || playback.frame) return
    const timer = setTimeout(next, 3600)
    return () => clearTimeout(timer)
  }, [playing, busy, state])
  return (
    <div className={'layout ' + (menu ? 'menu ' : '') + (collapsed ? 'collapsed' : '')}>
      <header className="top">
        <button className="mobile" onClick={() => setMenu(!menu)} aria-label="Toggle labs">
          <Menu />
        </button>
        <a className="brand" href="#outbox">
          <img src="/mark.svg" alt="" />
          System Design Labs
        </a>
        <button
          className="collapse"
          aria-label="Toggle sidebar"
          onClick={() => collapse(!collapsed)}
        >
          <PanelLeft />
        </button>
        <div
          className={
            'connection ' + ((kafka ? brokerStatus !== 'Kafka connected' : error) ? 'offline' : '')
          }
        >
          <i />
          {kafka
            ? brokerStatus
            : error
              ? 'Check connection'
              : state
                ? 'PostgreSQL connected'
                : 'Connecting…'}
        </div>
        <a
          href={repo}
          target="_blank"
          rel="noreferrer"
          className="github"
          aria-label="GitHub repository"
        >
          <Github />
          <span>GitHub</span>
          <ArrowUpRight />
        </a>
      </header>
      {menu && (
        <button className="scrim" aria-label="Dismiss menu" onClick={() => setMenu(false)} />
      )}
      <Sidebar slug={slug} open={open} close={() => setMenu(false)} />
      <main>
        <div className="content">
          <div className="heading">
            <div>
              <h1>{lab.title}</h1>
              <p>
                {replication
                  ? 'Each order lives on three Kafka brokers. What happens to the next sale when the leader goes offline?'
                  : kafka
                    ? 'Watch a real Kafka group handle a shoe sale. Add a consumer, kill the owner of P0, then see where its orders go.'
                    : lab.subtitle}
              </p>
            </div>
            <button className="btn guide" onClick={() => open('guide')}>
              <BookOpen />
              Lab guide
            </button>
          </div>
          {hot && (
            <div className="hot-modes">
              <a href="#hotkeys" aria-current={!kafka ? 'page' : undefined}>
                Guided sale
              </a>
              <a href="#hotkeys/kafka" aria-current={kafka && !replication ? 'page' : undefined}>
                <Activity /> Live Kafka
              </a>
              <a href="#hotkeys/replication" aria-current={replication ? 'page' : undefined}>
                Replication
              </a>
            </div>
          )}
          {kafka ? (
            <KafkaLab replication={replication} post={post} onStatus={setBrokerStatus} />
          ) : (
            <>
              {error && (
                <div role="alert">
                  {error}
                  <button
                    className="btn"
                    onClick={() => start(state?.scenario || selectedScenario.current)}
                  >
                    Reconnect
                  </button>
                </div>
              )}
              {isOutbox && <CheckoutStory scenario={state?.scenario} choose={choose} busy={busy} />}
              <section className="panel stage" ref={stage}>
                <div className={!isOutbox && !comparing ? 'toolbar pattern-toolbar' : 'toolbar'}>
                  {hot && state ? (
                    <SaleClock state={state} />
                  ) : (
                    <label className="picker">
                      <span>Scenario</span>
                      <div>
                        <select
                          aria-label="Scenario"
                          disabled={!state || busy}
                          value={state?.scenario || ''}
                          onChange={(e) => {
                            focusLesson()
                            start(e.target.value)
                          }}
                        >
                          {state ? (
                            Object.entries(
                              isOutbox
                                ? { ...state.scenarios, live: 'Live queue' }
                                : state.scenarios,
                            ).map(([id, label]) => (
                              <option key={id} value={id}>
                                {label}
                              </option>
                            ))
                          ) : (
                            <option value="">Loading…</option>
                          )}
                        </select>
                        <ChevronDown />
                      </div>
                    </label>
                  )}
                  <div className="controls">
                    <button
                      className="reset"
                      disabled={busy}
                      onClick={() => start(state?.scenario || selectedScenario.current)}
                    >
                      <RotateCcw />
                      Reset
                    </button>
                    {isOutbox && !live && (
                      <button
                        className="btn live-entry"
                        onClick={() => start('live')}
                        disabled={busy}
                      >
                        <Activity /> Live queue
                      </button>
                    )}
                    {!live && !comparing && (
                      <>
                        <button
                          className="btn back"
                          title="Review previous step"
                          aria-label="Previous step"
                          disabled={!state || state.index === 1 || busy}
                          onClick={() => review(state.index - 1)}
                        >
                          <StepBack />
                        </button>
                        <button
                          className="btn"
                          disabled={busy || playing || done || !state || !!error}
                          onClick={() => {
                            focusLesson()
                            next()
                          }}
                        >
                          <StepForward />
                          {hot && state?.index === 4
                            ? 'Add 4 workers'
                            : hot && state?.index === 5
                              ? 'Split hot key'
                              : 'Step'}
                        </button>
                        <button
                          className="btn primary"
                          disabled={!state || !!error || (!playing && busy)}
                          onClick={() => {
                            if (!playing) focusLesson()
                            if (playing) playback.pause()
                            else if (done) start(state.scenario, true)
                            else {
                              if (playback.paused) playback.resume()
                              else if (playback.frame) playback.seek()
                              play(true)
                            }
                          }}
                        >
                          {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
                          {playing ? 'Pause' : done ? 'Replay' : 'Run'}
                        </button>
                      </>
                    )}
                    {live && (
                      <span className="live-label">
                        <i />
                        Real time
                      </span>
                    )}
                  </div>
                </div>
                {comparing ? (
                  <RateCompare
                    key={state.id}
                    initial={state}
                    post={post}
                    Drawer={Drawer}
                    lab={lab}
                    reset={() => start('compare')}
                  />
                ) : live ? (
                  <LiveQueue
                    key={state.id}
                    initial={state}
                    lab={lab}
                    post={post}
                    Sql={Sql}
                    Inspector={Inspector}
                    Drawer={Drawer}
                    reset={() => start('live')}
                  />
                ) : (
                  <>
                    {reviewing && (
                      <div className="reviewing">
                        Reviewing step {state.index} · Database at step {latest.index}
                        <button onClick={() => review(latest.index)}>
                          Return to latest <ArrowRight />
                        </button>
                      </div>
                    )}
                    {hot ? (
                      state && <HotKeys key={state.id} state={state} pause={playback.pause} />
                    ) : isOutbox && playback.frame ? (
                      <Flow
                        state={state}
                        lab={lab}
                        open={open}
                        playback={playback}
                        Sql={Sql}
                        pool={pool}
                      />
                    ) : (
                      <Diagram state={state} lab={lab} open={open} />
                    )}
                    {!isOutbox && !hot && state && <PatternEvidence slug={slug} state={state} />}
                    <div className="step">
                      {state ? (
                        <>
                          <div className="step-count">
                            Step {state.index} of {state.steps.length}
                            <div>
                              {state.steps.map((s, i) => (
                                <i
                                  key={s + i}
                                  title={s}
                                  className={i < state.index ? 'filled' : ''}
                                />
                              ))}
                            </div>
                          </div>
                          <div className="description" aria-live="polite">
                            <strong>{state.steps[state.index - 1]}</strong>
                            <p>{state.detail}</p>
                            {state.preview && (
                              <p className="preview">
                                <b>Up next</b> {state.preview}
                              </p>
                            )}
                            {state.takeaway && (
                              <p className="preview">
                                <b>What this means</b> {state.takeaway}
                              </p>
                            )}
                            {done && ['direct', 'recovery'].includes(state.scenario) && (
                              <button
                                className="compare"
                                onClick={() =>
                                  choose(state.scenario === 'direct' ? 'recovery' : 'direct')
                                }
                              >
                                Try the same crash{' '}
                                {state.scenario === 'direct' ? 'with' : 'without'} an outbox{' '}
                                <ArrowRight />
                              </button>
                            )}
                          </div>
                          <button onClick={() => open('sql', state.index - 1)}>
                            <Code2 />
                            {isOutbox ? 'SQL details' : 'View SQL'}
                          </button>
                        </>
                      ) : (
                        <p>{error ? 'Waiting for PostgreSQL…' : 'Preparing tables…'}</p>
                      )}
                    </div>
                    {hot && state && history.length >= 5 && (
                      <SaleComparison history={history} state={state} review={review} busy={busy} />
                    )}
                    {!isOutbox && !hot && done && (
                      <PatternComparison
                        slug={slug}
                        results={results[slug]}
                        state={state}
                        busy={busy}
                        compare={(scenario) => start(scenario, true)}
                      />
                    )}
                  </>
                )}
              </section>
              {state && !live && !comparing && (
                <Inspector
                  key={state.id}
                  review={review}
                  busy={busy}
                  state={snapshot}
                  history={visibleHistory}
                  open={open}
                  tab={tab}
                  setTab={setTab}
                />
              )}
            </>
          )}
        </div>
      </main>
      {panel && (
        <Drawer
          key={panel.kind}
          panel={panel}
          close={() => setPanel(null)}
          open={open}
          state={state}
          history={history}
          lab={lab}
        />
      )}
    </div>
  )
}
createRoot(document.getElementById('root')).render(<App />)
