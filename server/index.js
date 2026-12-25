import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { KafkaRun } from './kafka.js'
import { LiveRun } from './live.js'
import { Run, LabError } from './engine.js'

const runs = new Map()
async function dispose(run) {
  runs.delete(run.id)
  await run.close().catch((error) => console.error('Cleanup failed', error.message))
}

setInterval(() => {
  for (const run of runs.values()) {
    if (!run.busy && Date.now() - run.touched > (run instanceof KafkaRun ? 120_000 : 15 * 60_000))
      void dispose(run)
  }
}, 30_000).unref()

async function api(req) {
  if (
    req.method !== 'POST' ||
    req.headers['content-type'] !== 'application/json' ||
    (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host)
  ) {
    throw new LabError(403, 'Use the local lab UI')
  }
  let body = ''
  for await (const chunk of req) {
    body += chunk
    if (body.length > 2048) throw new LabError(413, 'Request too large')
  }
  let input
  try {
    input = JSON.parse(body)
  } catch {
    throw new LabError(400, 'Invalid JSON')
  }
  const { lab, scenario, id, index } = input || {}
  let run = runs.get(id)
  if (run?.busy) throw new LabError(409, 'A step is running')
  if (req.url === '/api/close') {
    if (run) await dispose(run)
    return {}
  }
  if (req.url === '/api/kafka') {
    const start = input?.action === 'start'
    if (start) {
      if ([...runs.values()].filter((r) => r instanceof KafkaRun).length >= 3)
        throw new LabError(429, 'Three Kafka labs are open. Close another Kafka tab first.')
      run = new KafkaRun()
      runs.set(run.id, run)
    } else if (!(run instanceof KafkaRun))
      throw new LabError(410, 'Kafka session expired. Reconnect to start a fresh topic.')
    run.busy = true
    try {
      return await (start ? run.start() : run.command(input))
    } catch (e) {
      if (e.status !== 400 && e.status !== 409) await dispose(run)
      if (e.status) throw e
      console.error('Kafka:', e.message)
      throw new LabError(503, 'Lost the Kafka connection. Check the broker and reconnect.')
    } finally {
      run.busy = false
    }
  }
  if (run instanceof KafkaRun) throw new LabError(400, 'Use the Kafka lab controls.')
  if (req.url === '/api/start') {
    if (run) await dispose(run)
    if (runs.size >= 12)
      throw new LabError(429, 'Too many labs open. Close an idle tab or wait for expiry.')
    run = lab === 'outbox' && scenario === 'live' ? new LiveRun() : new Run(lab, scenario)
    runs.set(run.id, run)
  } else if (req.url === '/api/burst') {
    if (!run) throw new LabError(410, 'Experiment expired. Reset to reconnect.')
  } else if (req.url === '/api/live') {
    if (!(run instanceof LiveRun)) throw new LabError(410, 'Session expired. Reset the live queue.')
  } else if (req.url === '/api/step' || req.url === '/api/kill') {
    if (!run) throw new LabError(410, 'This session expired. Reset the lab to reconnect.')
    if (run instanceof LiveRun || index !== run.index)
      throw new LabError(409, 'Step changed. Reset the lab.')
  } else throw new LabError(404, 'Unknown action')
  try {
    if (req.url === '/api/burst') return await run.burst(input)
    if (run instanceof LiveRun) {
      if (req.url === '/api/live') return await run.command(input)
      run.busy = true
      try {
        return await run.start()
      } finally {
        run.busy = false
      }
    }
    return await run.advance(
      req.url === '/api/kill' ? { worker: input.worker, jobId: input.jobId } : undefined,
    )
  } catch (error) {
    if (![400, 409].includes(error.status)) await dispose(run)
    throw error
  }
}

const mime = {
  html: 'text/html',
  css: 'text/css',
  js: 'text/javascript',
  svg: 'image/svg+xml',
  woff2: 'font/woff2',
}
const server = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
  )
  try {
    if (req.url.startsWith('/api/')) {
      const result = await api(req)
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result))
      return
    }
    const path = req.url.split('?')[0]
    const file = path === '/' ? '/index.html' : path
    if (!/^\/(assets\/)?[\w-]+\.(html|js|css|svg|woff2)$/.test(file))
      throw new LabError(404, 'Not found')
    const content = await readFile(new URL('../dist' + file, import.meta.url))
    res.writeHead(200, { 'Content-Type': mime[file.split('.').pop()] }).end(content)
  } catch (error) {
    if (!error.status) console.error(error.message)
    res
      .writeHead(error.status || (error.code === 'ENOENT' ? 404 : 500), {
        'Content-Type': 'application/json',
      })
      .end(
        JSON.stringify({
          error: error.status
            ? error.message
            : 'Could not run the lab. Check PostgreSQL and reset.',
        }),
      )
  }
})
server.listen(3000, process.env.HOST || '127.0.0.1', () =>
  console.log('System Design Labs listening on port 3000'),
)
for (const signal of ['SIGTERM', 'SIGINT'])
  process.once(signal, async () => {
    server.close()
    await Promise.all([...runs.values()].map(dispose))
  })
