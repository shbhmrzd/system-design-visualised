// The clock is shared by both policies. Store four decimal places so even
// one millisecond of refill (0.0005 token) is exact in PostgreSQL.
const traffic = [
  { second: 5, count: 3 },
  { second: 6, count: 3 },
  { second: 7, count: 1 },
]

const refill = {
  fixed: `UPDATE quota
SET remaining = CASE WHEN $1::bigint / 6000 > last_ms / 6000
                     THEN 3 ELSE remaining END,
    last_ms = $1
WHERE policy = 'fixed' RETURNING remaining;`,
  bucket: `UPDATE quota
SET remaining = LEAST(3, remaining + ($1::bigint - last_ms) / 2000.0),
    last_ms = $1
WHERE policy = 'bucket' RETURNING remaining;`,
}

const spend = `UPDATE quota SET remaining = remaining - 1
WHERE policy = $1 AND remaining >= 1
RETURNING remaining;`

// Refill once, then spend a whole token for each request at the same instant.
// Both the guided walkthrough and side-by-side playground use these queries.
async function apply(s, mode, ms, count) {
  const actor = 'Rate limiter'
  const [start] = await s.query(actor, refill[mode], [ms])
  const before = Number(start.remaining)
  const responses = []
  let remaining = before
  for (let i = 0; i < count; i++) {
    const [spent] = await s.query(actor, spend, [mode])
    if (spent) remaining = Number(spent.remaining)
    responses.push({ status: spent ? 200 : 429, remaining })
  }
  return { before, remaining, responses }
}

async function guidedBurst(s, mode, { second, count }) {
  s.time = second
  const q = (sql, params) => s.query('Rate limiter', sql, params)
  await q('BEGIN;')
  if (!s.index) await q('INSERT INTO quota VALUES ($1,3,0);', [mode])
  const { responses } = await apply(s, mode, second * 1000, count)
  for (const response of responses) {
    await q(
      `INSERT INTO requests (at_second, status, remaining)
VALUES ($1, $2, $3) RETURNING *;`,
      [second, response.status, response.remaining],
    )
  }
  await q('COMMIT;')
}

export async function compareBurst(s, ms, count) {
  await s.query('Rate limiter', 'BEGIN;')
  const fixed = await apply(s, 'fixed', ms, count)
  const bucket = await apply(s, 'bucket', ms, count)
  await s.query('Rate limiter', 'COMMIT;')
  return { ms, count, fixed, bucket }
}

export const limiting = {
  scenarios: { fixed: 'Fixed window', bucket: 'Token bucket', compare: 'Side by side' },
  ddl: `CREATE TABLE quota (
  policy text PRIMARY KEY,
  remaining numeric(5,4) NOT NULL CHECK (remaining BETWEEN 0 AND 3),
  last_ms bigint NOT NULL
);
CREATE TABLE requests (
  id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at_second int NOT NULL,
  status int NOT NULL,
  remaining numeric(4,1) NOT NULL
);`,
  plan(mode) {
    if (mode === 'compare')
      return [
        {
          title: 'Both policies start full',
          detail: 'Both policies start with room for three requests from Maya.',
          takeaway: 'The same long-run rate can allow very different bursts.',
          active: [],
          execute: (s) =>
            s.query('Rate limiter', "INSERT INTO quota VALUES ('fixed',3,0), ('bucket',3,0);"),
        },
      ]
    const fixed = mode === 'fixed'
    const story = [
      {
        title: '5s · Maya refreshes three times',
        detail: fixed
          ? 'The stock API allows three requests per six-second window. All three pass, using the entire allowance for seconds 0–5.'
          : 'The bucket starts with three tokens. Each successful stock check costs one token. Refilling at one token every two seconds gives the same long-run rate as the fixed window.',
      },
      {
        preview: 'Three more requests arrive at second 6. How many will reach the stock API?',
        title: fixed ? '6s · A fresh window admits all three' : '6s · Half a token is not enough',
        detail: fixed
          ? 'The counter resets at second 6. Both bursts reach the API. The two windows each obey their limit, yet six requests arrive within a second.'
          : 'Only one second has passed. The bucket has 0.5 tokens. Each spend updates zero rows, so all three requests get HTTP 429 and the half token remains.',
      },
      {
        preview: 'Maya tries once more at second 7. Has she earned another request?',
        title: fixed ? '7s · The new window is full' : '7s · One token pays for the retry',
        detail: fixed
          ? 'Request seven gets HTTP 429 (too many requests). The next allowance arrives at second 12.'
          : 'Another half token has accrued. The retry spends one whole token and reaches the API.',
        takeaway: fixed
          ? 'A fixed window is simple, but a client can spend two full allowances across a boundary.'
          : 'Bucket capacity controls the burst. The refill rate controls sustained traffic. Choose both based on what the API can handle.',
      },
    ]
    return traffic.map((batch, i) => ({
      ...story[i],
      active: (!fixed && i === 1) || (fixed && i === 2) ? [0, 1] : [0, 1, 2],
      execute: (s) => guidedBurst(s, mode, batch),
    }))
  },
  async snapshot(s) {
    const Requests = await s.read('SELECT * FROM requests ORDER BY id')
    const Quota = await s.read(
      'SELECT policy, remaining::float, last_ms FROM quota ORDER BY policy',
    )
    const sent = Requests.filter((r) => r.status === 200).length
    return {
      tables: { Requests, Quota },
      stats: [
        Requests.length + ' requests',
        Number(Quota[0].remaining) + ' left',
        sent + ' received',
      ],
    }
  },
}
