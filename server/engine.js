import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { outbox } from './outbox.js'
import { consumer, isolation, optimistic, election } from './concurrency.js'
import { limiting, compareBurst } from './limiting.js'
import { fanout } from './fanout.js'
import { hotkeys } from './hotkeys.js'
import { aggregation } from './aggregation.js'
import { stampede } from './stampede.js'

const labs = {
  outbox,
  consumer,
  isolation,
  optimistic,
  election,
  limiting,
  fanout,
  aggregation,
  hotkeys,
  stampede,
}
const config = {
  connectionString:
    process.env.LAB_DATABASE_URL || 'postgres://lab:local-lab@127.0.0.1:55439/design_labs',
  connectionTimeoutMillis: 4000,
  statement_timeout: 5000,
  lock_timeout: 2000,
  application_name: 'system-design-labs',
}

export class LabError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

export class Run {
  id = randomUUID()
  schema = 'lab_' + this.id.replaceAll('-', '')
  clients = new Map()
  locks = new Map()
  offline = new Map()
  observations = []
  time = 0
  index = 0
  touched = Date.now()
  busy = false
  trace = []

  constructor(lab, scenario) {
    if (!Object.hasOwn(labs, lab)) throw new LabError(400, 'Unknown lab')
    this.lab = labs[lab]
    this.scenario = scenario || Object.keys(this.lab.scenarios)[0]
    if (!Object.hasOwn(this.lab.scenarios, this.scenario))
      throw new LabError(400, 'Unknown scenario')
    this.steps = this.lab.plan(this.scenario)
  }

  async connect(actor) {
    const client = new pg.Client(config)
    client.on('error', () => {
      this.failed = true
    })
    await client.connect()
    this.clients.set(actor, client)
    await client.query('SET search_path TO ' + this.schema)
    return client
  }

  async query(actor, sql, params = []) {
    const client = this.clients.get(actor) || (await this.connect(actor))
    const { rows, rowCount, command } = await client.query(sql, params)
    this.trace.push({ actor, sql, params, rows, rowCount, command })
    return rows
  }

  async read(sql) {
    return (await this.reader.query(sql)).rows
  }

  async crash(actor) {
    const client = this.clients.get(actor)
    this.clients.delete(actor)
    client.removeAllListeners('error')
    client.on('error', () => {}) // This session is deliberately terminated by the supervisor.
    try {
      const [row] = await this.query(
        'Supervisor',
        'SELECT pg_terminate_backend($1, 2000) AS terminated;',
        [client.processID],
      )
      if (!row.terminated) throw new Error('Worker still connected')
    } finally {
      await client.end()
    }
  }

  async initialize() {
    this.reader = await this.connect('Inspector')
    await this.reader.query('CREATE SCHEMA ' + this.schema)
    await this.reader.query(this.lab.ddl)
  }

  async burst({ index, ms, count }) {
    if (
      this.lab !== limiting ||
      this.scenario !== 'compare' ||
      this.busy ||
      !this.index ||
      index !== this.index
    )
      throw new LabError(409, 'The experiment changed. Reset to try again.')
    if (
      !Number.isSafeInteger(ms) ||
      ms < this.time ||
      ms > 2147483647 ||
      !Number.isInteger(count) ||
      count < 1 ||
      count > 10
    )
      throw new LabError(400, 'Use 1–10 requests and a forward-moving clock.')
    if (this.failed) throw new LabError(410, 'Connection closed. Reset the experiment.')
    this.busy = true
    this.touched = Date.now()
    this.trace = []
    try {
      const result = await compareBurst(this, ms, count)
      this.time = ms
      return { ...result, index: ++this.index, trace: this.trace }
    } finally {
      this.busy = false
    }
  }

  async advance(interruption) {
    if (interruption) {
      const { worker, jobId } = interruption
      if (
        this.busy ||
        !this.lab.interrupt ||
        !this.clients.has(worker) ||
        !this.locks.has(worker) ||
        this.locks.get(worker).id !== jobId
      ) {
        throw new LabError(409, 'That worker no longer holds this job.')
      }
      this.steps = [...this.steps.slice(0, this.index), ...this.lab.interrupt(this, worker)]
    }
    const step = this.steps[this.index]
    if (!step || this.busy) throw new LabError(409, 'Step unavailable')
    if (this.failed) throw new LabError(410, 'A database session closed. Reset this lab.')
    this.busy = true
    this.touched = Date.now()
    this.trace = []
    this.frames = []
    try {
      if (!this.index) await this.initialize()
      await step.execute(this)
      const data = this.frames.length ? this.lastSnapshot : await this.lab.snapshot(this)
      return {
        id: this.id,
        index: ++this.index,
        scenario: this.scenario,
        scenarios: this.lab.scenarios,
        schema: this.schema,
        ddl: this.lab.ddl,
        steps: this.steps.map((s) => s.title),
        detail: step.detail,
        preview: this.steps[this.index]?.preview,
        takeaway: step.takeaway,
        active: step.active,
        trace: this.trace,
        time: this.time,
        tables: data.tables,
        stats: data.stats,
        frames: this.frames,
      }
    } finally {
      this.busy = false
    }
  }

  async close() {
    await Promise.allSettled([...this.clients.values()].map((c) => c.end()))
    this.clients.clear()
    if (this.reader) {
      const admin = new pg.Client(config)
      try {
        await admin.connect()
        await admin.query('DROP SCHEMA IF EXISTS ' + this.schema + ' CASCADE')
      } finally {
        await admin.end()
      }
    }
  }
}
