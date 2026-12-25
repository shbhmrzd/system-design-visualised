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
  Table2,
  Terminal,
  X,
  ListTree,
  CircleCheck,
} from 'lucide-react'
import { labs, roadmap } from './labs'
import { Illustration } from './Art'
import './styles.css'

const repo = 'https://github.com/shbhmrzd/system-design-visualised'
const labKey = () =>
  Object.hasOwn(labs, location.hash.slice(1)) ? location.hash.slice(1) : 'outbox'
const titleCase = (s) => s.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase())
async function post(action, data, keepalive = false) {
  const response = await fetch('/api/' + action, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    keepalive,
  })
  const result = await response.json()
  if (!response.ok) throw Error(result.error)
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
  return (
    <div className="diagram">
      {lab.nodes.map(([type, label, desc], i) => (
        <div className="station" key={label}>
          <button
            className={'device ' + (state?.index > 1 && state.active.includes(i) ? 'active' : '')}
            onClick={() => open('node', i)}
          >
            <Illustration type={type} />
            <strong>{label}</strong>
            <small>{state?.index > 1 ? state.stats[i] : desc}</small>
          </button>
          {lab.edges[i] && (
            <div
              className={
                'link ' +
                (lab.nodes.length === 3 && lab.nodes[1][0] === 'db' && i === 1 ? 'reverse ' : '') +
                (state?.index > 1 && state.active.includes(i) && state.active.includes(i + 1)
                  ? 'flow'
                  : '')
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
const tabIcons = { Messages: MessagesSquare, Orders: ListTree, Activity: Activity }
function Inspector({ state, history, open, tab, setTab }) {
  const tables = state.tables
  const selected = tab in tables || tab === 'Activity' ? tab : Object.keys(tables)[0]
  const items = tables[selected]
  const keys = items?.length ? Object.keys(items[0]).slice(0, 6) : []
  return (
    <section className="panel inspector">
      <div className="tabs">
        {Object.keys(tables)
          .concat('Activity')
          .map((key) => {
            const Icon = tabIcons[key] || Table2
            return (
              <button
                className={selected === key ? 'chosen' : ''}
                key={key}
                onClick={() => setTab(key)}
              >
                <Icon />
                {key === 'Jobs' ? 'Jobs table' : key === 'Activity' ? 'Event log' : key}
                {tables[key] && <b>{tables[key].length}</b>}
              </button>
            )
          })}
        <button className="schema" onClick={() => open('schema')}>
          <Database />
          View schema
        </button>
      </div>
      {selected === 'Activity' ? (
        <div className="log">
          {history.map((h) => (
            <button key={h.index} onClick={() => open('sql', h.index - 1)}>
              <CircleCheck />
              {h.steps[h.index - 1]}
              <span>
                t+{h.time}s · {h.trace.length} queries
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

function Sql({ sql }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="sql">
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
        <button className="btn" onClick={() => open('sql', state.index - 1)}>
          <Code2 />
          Inspect SQL
        </button>
      </>
    )
  } else if (kind === 'node') {
    const [, name, desc] = lab.nodes[arg]
    heading = name
    const jobs = state?.tables.Jobs
    content = (
      <>
        <h4>
          {desc}
          <span>{state?.stats[arg]}</span>
        </h4>
        <p>
          {lab.title === 'Transactional outbox'
            ? [
                'One transaction saves the business rows and events. Roll back that transaction to verify that neither table gains rows.',
                'The jobs table is the durable outbox. Its partial index excludes completed and dead jobs from the ready queue.',
                'Three independent sessions claim rows. Locks last until commit, rollback or disconnect. Step through the claims to see the assignments.',
                'A separate PostgreSQL connection inserts into messages. This models a broker that cannot roll back a publication when a worker fails.',
              ][arg]
            : lab.guide[0][1]}
        </p>
        {jobs && arg === 2 && (
          <dl>
            {[1, 2, 3].map((id) => {
              const name = 'Worker ' + id
              const job = jobs.find((j) => j.worker === name)
              const crashed = history.some((h) => h.steps[h.index - 1] === name + ' crashes')
              return (
                <div key={id}>
                  <dt>{name}</dt>
                  <dd>{job ? 'Holds job ' + job.id : crashed ? 'Disconnected' : 'Idle'}</dd>
                </div>
              )
            })}
          </dl>
        )}
        <h4>Activity</h4>
        {history
          .filter((h) => h.active.includes(arg))
          .map((h) => (
            <button key={h.index} className="inspect" onClick={() => open('sql', h.index - 1)}>
              {h.steps[h.index - 1]}
              <ArrowRight />
            </button>
          ))}
        {!history.some((h) => h.active.includes(arg)) && (
          <p>No activity yet. Advance the scenario to see this component in action.</p>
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
          playback. Reset or a scenario change creates a fresh schema. Inactive runs expire after 15
          minutes.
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
  const lab = labs[slug]
  const [history, setHistory] = useState([])
  const state = history.at(-1)
  const [panel, setPanel] = useState(null)
  const [tab, setTab] = useState('')
  const [playing, play] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [menu, setMenu] = useState(false)
  const [collapsed, collapse] = useState(false)
  const current = useRef(null)
  const selectedScenario = useRef()
  const sequence = useRef(0)
  const done = state && state.index === state.steps.length

  function open(kind, arg) {
    play(false)
    setPanel({ kind, arg })
    setMenu(false)
  }
  async function request(action, options, auto = false) {
    const token = ++sequence.current
    setBusy(true)
    setError('')
    if (action === 'start') {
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
      setHistory((prev) => (action === 'start' ? [next] : [...prev, next]))
      if (next.index === next.steps.length) play(false)
    } catch (e) {
      if (token === sequence.current) {
        setError(e.message)
        play(false)
      }
    } finally {
      if (token === sequence.current) setBusy(false)
    }
  }
  function start(scenario, auto = false) {
    request('start', { lab: slug, scenario }, auto)
  }
  function next() {
    request('step', { index: state.index })
  }
  useEffect(() => {
    const change = () => {
      setSlug(labKey())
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
    start()
  }, [slug])
  useEffect(() => {
    if (!playing || busy || !state || done) return
    const timer = setTimeout(next, 2100)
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
        <div className={'connection ' + (error ? 'offline' : '')}>
          <i />
          {error ? 'Check connection' : state ? 'PostgreSQL connected' : 'Connecting…'}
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
              <p>{lab.subtitle}</p>
            </div>
            <button className="btn guide" onClick={() => open('guide')}>
              <BookOpen />
              Lab guide
            </button>
          </div>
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
          <section className="panel stage">
            <div className="toolbar">
              <label className="picker">
                <span>Scenario</span>
                <div>
                  <select
                    aria-label="Scenario"
                    disabled={!state || busy}
                    value={state?.scenario || ''}
                    onChange={(e) => start(e.target.value)}
                  >
                    {state ? (
                      Object.entries(state.scenarios).map(([id, label]) => (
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
              <div className="controls">
                <button
                  className="reset"
                  disabled={busy}
                  onClick={() => start(state?.scenario || selectedScenario.current)}
                >
                  <RotateCcw />
                  Reset
                </button>
                <button
                  className="btn"
                  disabled={busy || playing || done || !state || !!error}
                  onClick={next}
                >
                  <StepForward />
                  Step
                </button>
                <button
                  className="btn primary"
                  disabled={!state || !!error || (!playing && busy)}
                  onClick={() =>
                    playing ? play(false) : done ? start(state.scenario, true) : play(true)
                  }
                >
                  {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
                  {playing ? 'Pause' : done ? 'Replay' : 'Run'}
                </button>
              </div>
            </div>
            <Diagram state={state} lab={lab} open={open} />
            <div className="step">
              {state ? (
                <>
                  <div className="step-count">
                    Step {state.index} of {state.steps.length}
                    <div>
                      {state.steps.map((s, i) => (
                        <i key={s + i} title={s} className={i < state.index ? 'filled' : ''} />
                      ))}
                    </div>
                  </div>
                  <div className="description" aria-live="polite">
                    <strong>{state.steps[state.index - 1]}</strong>
                    <p>{state.detail}</p>
                  </div>
                  <button onClick={() => open('sql', state.index - 1)}>
                    <Code2 />
                    View SQL
                  </button>
                </>
              ) : (
                <p>{error ? 'Waiting for PostgreSQL…' : 'Preparing tables…'}</p>
              )}
            </div>
          </section>
          {state && (
            <Inspector state={state} history={history} open={open} tab={tab} setTab={setTab} />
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
