// A deterministic, one-second scheduler. PostgreSQL holds the ordered input
// and the current run's projection. Each replay starts from the same orders.
const route = `INSERT INTO events (order_id, product, arrived_s, lane)
SELECT id, product, arrived_s,
  CASE product
    WHEN 'Blue' THEN CASE WHEN $1 THEN (id - 1) % 4 ELSE 0 END
    WHEN 'Red' THEN 1 WHEN 'Gold' THEN 2 ELSE 3
  END
FROM orders WHERE arrived_s = $2
RETURNING *;`

// A lane has a single owner. Its four service slots are replenished each
// second. The next eight events fit in the buffer. The rest stay upstream.
// Ranking by ID also admits previously blocked events before newer ones.
const serve = `WITH fifo AS (
  SELECT e.order_id, w.worker,
    row_number() OVER (PARTITION BY e.lane ORDER BY e.order_id) AS pos
  FROM events e JOIN workers w USING (lane)
  WHERE e.done_s IS NULL
)
UPDATE events e SET
  stage = CASE WHEN f.pos <= 4 THEN 'Counted'
               WHEN f.pos <= 12 THEN 'Buffered'
               ELSE 'Upstream' END,
  admitted_s = CASE WHEN f.pos <= 12 THEN coalesce(e.admitted_s, $1::int) END,
  done_s = CASE WHEN f.pos <= 4 THEN $1::int END
FROM fifo f WHERE e.order_id = f.order_id
RETURNING e.order_id, f.worker, e.stage, e.admitted_s, e.done_s;`

const partials = `SELECT lane, product, count(*)::int AS orders
FROM events WHERE stage = 'Counted'
GROUP BY lane, product ORDER BY lane, product`

const merge = `WITH partials AS (
  ${partials}
)
SELECT product, sum(orders)::int AS orders
FROM partials GROUP BY product ORDER BY product;`

const story = [
  [
    'Eight orders take the same route',
    'We route orders by product. Eight of every eleven orders are for Blue, making it a hot key. All eight go to P0. Its worker counts four and leaves four waiting. Select P0 to see the order IDs.',
  ],
  [
    'P0 runs out of space',
    'Worker 1 counts four more orders, but eight new ones arrive. All eight buffer slots fill. The other workers each use only one of their four slots. Each partition has a single owner to keep its events in order.',
    'There is room for 16 orders per second across the pool. Can it keep up with 11?',
  ],
  [
    'The slowdown reaches the source',
    'P0 frees four slots. Only four of the eight new Blue orders fit. The producer must hold the other four upstream. This is backpressure. Other products can still flow because this source has a separate queue per partition.',
    'Where will the next eight Blue orders wait when P0 is full?',
  ],
  [
    'The four-second sale ends',
    'P0 admits the four orders held back last second. All eight new Blue orders wait upstream. Of 44 orders, 28 have been counted. With 16 still pending, P0 needs four more seconds to catch up if arrivals stop.',
    'How many sales are missing from the dashboard at the end of the sale?',
  ],
  [
    'Four extra workers get no partition',
    'Replay the same four seconds with eight workers. P0 still has just one owner, and workers 5–8 have no assignment. The pool still counts seven orders per second. Even with more partitions, a single key still maps to just one of them.',
    'Add four workers and replay the sale. Can any of them help P0?',
  ],
  [
    'Split the hot key and merge the counts',
    'Replay with the original four workers. Give each Blue order a suffix from 0 to 3 using its order ID. Each partition now gets two Blue orders per second. Sum the four partial counts by product to recover one Blue total.',
    'What if we spread Blue orders across four keys and use just four workers?',
    'Splitting works for counts and sums. It loses product-wide ordering. Keep one owner when each action must see the previous one, such as a stock check followed by a reservation.',
  ],
]

export const hotkeys = {
  scenarios: { sale: 'Flash sale' },
  ddl: `CREATE TABLE orders (
    id integer PRIMARY KEY, product text NOT NULL, arrived_s integer NOT NULL
  );
  CREATE TABLE workers (
    worker integer PRIMARY KEY, lane integer UNIQUE
  );
  CREATE TABLE events (
    order_id integer PRIMARY KEY REFERENCES orders(id),
    product text NOT NULL, arrived_s integer NOT NULL, lane integer NOT NULL,
    stage text, admitted_s integer, done_s integer
  );`,
  plan() {
    return story.map(([title, detail, preview, takeaway], i) => ({
      title,
      detail,
      preview,
      takeaway,
      active: [0, 1, 2],
      async execute(s) {
        const replay = i >= 4
        const split = i === 5
        s.time = replay ? 4 : i + 1
        if (replay) await s.query('Replay', 'TRUNCATE events, workers;')
        if (!i || replay) {
          await s.query(
            'Scheduler',
            `INSERT INTO workers (worker, lane)
SELECT n, CASE WHEN n <= 4 THEN n - 1 END
FROM generate_series(1, $1::int) n RETURNING *;`,
            [i === 4 ? 8 : 4],
          )
        }
        if (!replay) {
          await s.query(
            'Checkout',
            `INSERT INTO orders (id, product, arrived_s)
SELECT ($1::int - 1) * 11 + n,
       CASE n WHEN 9 THEN 'Red' WHEN 10 THEN 'Gold'
              WHEN 11 THEN 'Mint' ELSE 'Blue' END, $1
FROM generate_series(1, 11) n RETURNING *;`,
            [s.time],
          )
        }
        for (let tick = replay ? 1 : s.time; tick <= s.time; tick++) {
          await s.query('Router · ' + tick + 's', route, [split, tick])
          await s.query('Workers · ' + tick + 's', serve, [tick])
        }
        await s.query('Partition counts', partials)
        await s.query('Sales dashboard', merge)
      },
    }))
  },
  async snapshot(s) {
    const events = await s.read('SELECT * FROM events ORDER BY order_id')
    const workers = await s.read('SELECT * FROM workers ORDER BY worker')
    const lanes = await s.read(`SELECT lane, worker,
      count(*) FILTER (WHERE admitted_s = ${s.time})::int AS admitted,
      count(*) FILTER (WHERE arrived_s = ${s.time})::int AS offered,
      count(*) FILTER (WHERE stage = 'Upstream')::int AS upstream,
      count(*) FILTER (WHERE stage = 'Buffered')::int AS buffered,
      count(*) FILTER (WHERE done_s = ${s.time})::int AS processed
      FROM workers JOIN events USING (lane)
      GROUP BY lane, worker ORDER BY lane`)
    const counts = await s.read(partials)
    const totals = await s.read(merge)
    return {
      tables: {
        Partitions: lanes,
        Events: events,
        Workers: workers,
        Partials: counts,
        Totals: totals,
      },
      stats: [
        events.length + ' orders',
        workers.length + ' workers',
        totals.find((t) => t.product === 'Blue').orders + ' Blue',
      ],
    }
  },
}
