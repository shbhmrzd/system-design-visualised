// All callers have already missed the same key when this batch starts.
// Share only the in-flight load, and forget it even if the query fails.
function coalesce(load) {
  let pending
  return () => {
    pending ??= load().finally(() => {
      pending = undefined
    })
    return pending
  }
}

export const stampede = {
  scenarios: { independent: 'Independent loads', shared: 'Share one load' },
  ddl: `CREATE TABLE products (sku text PRIMARY KEY, price integer);
  CREATE TABLE cache (sku text PRIMARY KEY, price integer, expires_s integer);
  CREATE TABLE requests (id integer PRIMARY KEY, sku text, result text, price integer);
  CREATE TABLE origin_reads (id serial PRIMARY KEY, sku text, price integer);`,
  plan(mode) {
    const shared = mode === 'shared'
    return [
      {
        title: 'A popular shoe goes on sale',
        detail:
          'The store just cut the price from $90 to $70. A cached copy still shows $90 until second 10. Six shoppers are about to open the same product page.',
        active: [1, 2],
        async execute(s) {
          s.time = 9
          await s.query('Shop', "INSERT INTO products VALUES ('blue', 70) RETURNING *;")
          await s.query('Cache', "INSERT INTO cache VALUES ('blue', 90, 10) RETURNING *;")
        },
      },
      {
        title: 'Six requests miss the same key',
        detail:
          'The cached price has expired. All six requests check before a fresh price comes back. Each needs the same value. This is how a single expiry can start a cache stampede.',
        preview: 'What happens when six shoppers arrive at the exact expiry time?',
        active: [0, 1],
        async execute(s) {
          s.time = 10
          await s.query(
            'Cache',
            `INSERT INTO requests
SELECT n, 'blue', CASE WHEN c.price IS NULL THEN 'Miss' ELSE 'Hit' END, c.price
FROM generate_series(1, 6) n
LEFT JOIN cache c ON c.sku = 'blue' AND c.expires_s > $1
RETURNING *;`,
            [s.time],
          )
        },
      },
      {
        title: shared ? 'Five requests join the first lookup' : 'Every request fetches the price',
        detail: shared
          ? 'The first caller starts a database lookup. The next five get the same JavaScript promise while it is in flight. One query supplies all six responses.'
          : 'Each caller starts a separate database lookup before the cache is filled. Open View SQL and count the identical product reads. This extra work can slow the database and let even more misses pile up.',
        preview: 'How many database lookups will six misses cause?',
        active: [1, 2],
        async execute(s) {
          let lookups = 0
          const load = async () => {
            const [row] = await s.query(
              'Origin ' + ++lookups,
              `INSERT INTO origin_reads (sku, price)
SELECT sku, price FROM products WHERE sku = $1 RETURNING *;`,
              ['blue'],
            )
            return row.price
          }
          const fetchPrice = shared ? coalesce(load) : load
          const misses = await s.read("SELECT id FROM requests WHERE result = 'Miss' ORDER BY id")
          const prices = await Promise.all(misses.map(() => fetchPrice()))
          await s.query(
            'Cache',
            `UPDATE cache SET price = $1, expires_s = $2
WHERE sku = 'blue' RETURNING *;`,
            [prices[0], s.time + 10],
          )
          await s.query(
            'Shop',
            `UPDATE requests r SET price = p.price, result = 'Served'
FROM unnest($1::integer[]) WITH ORDINALITY AS p(price, id)
WHERE r.id = p.id RETURNING r.*;`,
            [prices],
          )
        },
      },
      {
        title: 'A seventh shopper gets a cache hit',
        detail:
          'The next shopper sees the fresh $70 price. The origin read count stays the same. Both designs cache the result. They differ while the first lookup is still running.',
        preview: 'Will one more shopper cause another product lookup?',
        takeaway: shared
          ? 'Sharing a lookup protects the origin, but all waiters depend on its success. Bound the wait. Each server can still issue its own lookup unless they coordinate.'
          : 'A high average hit rate can hide a sudden rush of database reads. Share in-flight work for the same key to reduce the spike.',
        active: [0, 1],
        async execute(s) {
          s.time = 11
          await s.query(
            'Cache',
            `INSERT INTO requests
SELECT 7, sku, 'Hit', price FROM cache
WHERE sku = 'blue' AND expires_s > $1 RETURNING *;`,
            [s.time],
          )
        },
      },
    ]
  },
  async snapshot(s) {
    const requests = await s.read('SELECT * FROM requests ORDER BY id')
    const reads = await s.read('SELECT * FROM origin_reads ORDER BY id')
    const cache = await s.read('SELECT * FROM cache')
    return {
      tables: {
        Requests: requests,
        'Origin reads': reads,
        Cache: cache,
        Products: await s.read('SELECT * FROM products'),
      },
      stats: [
        requests.length + ' requests',
        cache[0].expires_s > s.time ? '$' + cache[0].price + ' cached' : 'Expired',
        reads.length + (reads.length === 1 ? ' lookup' : ' lookups'),
      ],
    }
  },
}
