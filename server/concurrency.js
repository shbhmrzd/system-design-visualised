// Every action runs against the same isolated database schema as the inspector.
const step = (title, detail, active, execute, preview, takeaway) => ({
  title,
  detail,
  active,
  execute,
  preview,
  takeaway,
})

export const consumer = {
  scenarios: { naive: 'No deduplication', safe: 'Unique receipt' },
  ddl: `CREATE TABLE accounts (id int PRIMARY KEY, balance int NOT NULL);
CREATE TABLE receipts (message_id text PRIMARY KEY);
CREATE TABLE deliveries (attempt int GENERATED ALWAYS AS IDENTITY, message_id text);`,
  plan(mode) {
    const safe = mode === 'safe'
    async function deliver(s) {
      await s.query('Broker', "INSERT INTO deliveries (message_id) VALUES ('m-42');")
      const q = (sql) => s.query('Consumer', sql)
      await q('BEGIN;')
      const accepted =
        !safe ||
        (
          await q(`INSERT INTO receipts VALUES ('m-42')
ON CONFLICT DO NOTHING RETURNING message_id;`)
        ).length
      if (accepted) await q('UPDATE accounts SET balance = balance + 50 WHERE id = 1 RETURNING *;')
      await q('COMMIT;')
    }
    return [
      step(
        'One return, one refund request',
        'Maya returns her shoes. The store sends one refund message, m-42, for $50 in store credit. Her balance starts at $0.',
        [2],
        (s) => s.query('Setup', 'INSERT INTO accounts VALUES (1, 0);'),
      ),
      step(
        'Delivery succeeds, acknowledgment lost',
        'The consumer commits the credit. The broker has no acknowledgment and will redeliver m-42.',
        [0, 1, 2],
        deliver,
        'The credit commits, but the reply to the broker is lost. Who knows the refund succeeded?',
      ),
      step(
        safe ? 'Duplicate ignored' : 'Double credit',
        safe
          ? 'The unique receipt already exists. RETURNING yields no rows, so the consumer skips the credit.'
          : 'Without a receipt, the same message adds another 50. Switch scenarios to protect the balance.',
        [0, 1, 2],
        deliver,
        'The broker sends m-42 again. What balance should Maya see?',
        safe
          ? 'Save the message ID and the credit in one transaction. A retry can then safely do nothing.'
          : 'Both deliveries committed. Use a unique message receipt to turn the second delivery into a no-op.',
      ),
    ]
  },
  async snapshot(s) {
    const Accounts = await s.read('SELECT * FROM accounts')
    const Deliveries = await s.read('SELECT * FROM deliveries ORDER BY attempt')
    const Receipts = await s.read('SELECT * FROM receipts')
    return {
      tables: { Accounts, Deliveries, Receipts },
      stats: [
        `${Deliveries.length} deliveries`,
        `${Receipts.length} receipts`,
        `Balance ${Accounts[0].balance}`,
      ],
    }
  },
}

const stock =
  'CREATE TABLE inventory (sku text PRIMARY KEY, units int NOT NULL, version int NOT NULL DEFAULT 1);'
const seed = "INSERT INTO inventory (sku, units) VALUES ('A', 10);"
const read = "SELECT * FROM inventory WHERE sku = 'A';"
const update =
  "UPDATE inventory SET units = units - 1, version = version + 1 WHERE sku = 'A' RETURNING *;"
async function observe(s, actor) {
  const [row] = await s.query(actor, read)
  s.observations.push({ actor, ...row })
}
async function inventory(s) {
  const rows = await s.read(read)
  const latest = (actor) => s.observations.findLast((r) => r.actor === actor)?.units
  return {
    tables: { Reads: [...s.observations], Inventory: rows },
    stats: [
      `Last read: ${latest('Session A') ?? '–'}`,
      `${rows[0].units} committed`,
      `Last read: ${latest('Session B') ?? '–'}`,
    ],
  }
}

export const isolation = {
  scenarios: { committed: 'Read committed', repeatable: 'Repeatable read' },
  ddl: stock,
  snapshot: inventory,
  plan(mode) {
    const stable = mode === 'repeatable'
    return [
      step(
        'Session A opens a transaction',
        'A stock report reads 10 pairs of shoes for its summary. It will read the same item again for the detail page.',
        [0, 1],
        async (s) => {
          await s.query('Setup', seed)
          await s.query(
            'Session A',
            stable
              ? 'BEGIN ISOLATION LEVEL REPEATABLE READ;'
              : 'BEGIN ISOLATION LEVEL READ COMMITTED;',
          )
          await observe(s, 'Session A')
        },
      ),
      step(
        'Session B buys a unit',
        'The update commits independently. The inventory table now contains nine units.',
        [1, 2],
        async (s) => {
          await s.query('Session B', update)
          await observe(s, 'Session B')
        },
        'A shopper buys one pair while the report stays open. What will the database show?',
      ),
      step(
        'Session A reads again',
        stable
          ? 'A keeps its original snapshot and sees ten units even though B committed.'
          : 'A new statement gets a fresh snapshot. A sees nine units in the same transaction.',
        [0, 1],
        (s) => observe(s, 'Session A'),
        'The report reads the same item again. Will the detail page show 10 or 9?',
      ),
      step(
        'Session A commits',
        'Outside the transaction, a new snapshot includes the purchase. Both sessions now see nine.',
        [0, 1],
        async (s) => {
          await s.query('Session A', 'COMMIT;')
          await observe(s, 'Session A')
        },
        'After the report commits, which count will a new query see?',
        stable
          ? 'Use one repeatable-read transaction when every page of a report needs the same snapshot.'
          : 'Read committed lets each statement see newer data. Two queries in one report can disagree.',
      ),
    ]
  },
}

export const optimistic = {
  scenarios: { unprotected: 'Blind write', guarded: 'Version check' },
  ddl: stock,
  snapshot: inventory,
  plan(mode) {
    const guarded = mode === 'guarded'
    async function buy(s, actor) {
      const { units, version } = s.observations.findLast((r) => r.actor === actor)
      return s.query(
        actor,
        `UPDATE inventory SET units = $1, version = version + 1
WHERE sku = 'A'${guarded ? ' AND version = $2' : ''} RETURNING *;`,
        guarded ? [units - 1, version] : [units - 1],
      )
    }
    const steps = [
      step(
        'Two buyers read the same stock',
        'Maya and Leo each buy a pair. Both checkouts read 10 pairs at version 1 and plan to write 9. Two sales should leave 8.',
        [0, 1, 2],
        async (s) => {
          await s.query('Setup', seed)
          await observe(s, 'Session A')
          await observe(s, 'Session B')
        },
      ),
      step(
        'Session A writes first',
        'The first sale commits. The stock version advances from 1 to 2.',
        [0, 1],
        (s) => buy(s, 'Session A'),
        'Maya checks out first. What happens to the version number?',
      ),
      step(
        guarded ? 'Stale write rejected' : 'One sale lost',
        guarded
          ? 'Version 1 no longer matches. B updates zero rows and must read again.'
          : 'B overwrites the stock with nine. Two sales have reduced the inventory by only one unit.',
        [1, 2],
        (s) => buy(s, 'Session B'),
        'Leo still has version 1. Will PostgreSQL accept his old calculation?',
        guarded
          ? undefined
          : 'Both writes succeeded, but one sale disappeared from the count. Make the version part of the write condition.',
      ),
    ]
    if (guarded)
      steps.push(
        step(
          'Session B retries',
          'B reads version 2 and recomputes the update. The inventory now reflects both purchases.',
          [1, 2],
          async (s) => {
            await observe(s, 'Session B')
            await buy(s, 'Session B')
          },
          'Leo reads the new count. What should he write this time?',
          'Zero updated rows signal a conflict. Read again and recalculate before retrying.',
        ),
      )
    return steps
  },
}

export const election = {
  scenarios: { disconnect: 'Leader disconnect', commit: 'Transaction commits' },
  ddl: 'CREATE TABLE election (round int GENERATED ALWAYS AS IDENTITY, candidate text, acquired boolean);',
  plan(mode) {
    const disconnect = mode === 'disconnect'
    async function run(s, actor) {
      // Use the run schema OID as the lock namespace so labs never compete.
      await s.query(
        actor,
        `INSERT INTO election (candidate, acquired)
SELECT $1, pg_try_advisory${disconnect ? '' : '_xact'}_lock(
  current_schema()::regnamespace::oid::int, 42
) RETURNING *;`,
        [actor],
      )
    }
    return [
      step(
        'Node A becomes leader',
        'Two schedulers want to send the nightly stock report. Node A acquires the exclusive lock for report 42.',
        [0, 1],
        async (s) => {
          if (!disconnect) await s.query('Node A', 'BEGIN;')
          await run(s, 'Node A')
        },
      ),
      step(
        'Node B tries the same key',
        'The nonblocking call returns false immediately. B can continue doing other work.',
        [1, 2],
        (s) => run(s, 'Node B'),
        'Can Node B acquire the same key while A holds it?',
      ),
      step(
        disconnect ? 'Node A disconnects' : 'Node A commits',
        disconnect
          ? 'The server releases session locks when the connection ends.'
          : 'Transaction-level locks expire at commit. The session stays connected.',
        [0, 1],
        (s) => (disconnect ? s.crash('Node A') : s.query('Node A', 'COMMIT;')),
        disconnect
          ? 'Node A loses its database connection. Who holds the key next?'
          : 'Node A commits but stays connected. Does it still hold the key?',
      ),
      step(
        'Node B takes over',
        disconnect
          ? 'B holds the session lock until it disconnects or unlocks.'
          : 'B wins the next round. Its autocommit statement releases the transaction lock immediately.',
        [1, 2],
        (s) => run(s, 'Node B'),
        'Node B tries again. Will a lock remain after its statement finishes?',
        disconnect
          ? 'Session ownership lasts until unlock or disconnect. A new leader must explicitly acquire the free key.'
          : 'Protect short tasks with a transaction lock. B must keep a transaction open if it needs the lock for more than one statement.',
      ),
    ]
  },
  async snapshot(s) {
    const Election = await s.read('SELECT * FROM election ORDER BY round')
    const Locks = await s.read(`SELECT pid, mode, granted FROM pg_locks
      WHERE locktype='advisory' AND classid=current_schema()::regnamespace::oid AND objid=42`)
    return {
      tables: { Election, Locks },
      stats: ['Node A', 'PostgreSQL', 'Node B'].map((actor) => {
        if (actor === 'PostgreSQL') return Locks.length ? 'Key 42 locked' : 'Key 42 free'
        const client = s.clients.get(actor)
        if (Locks.some((l) => l.pid === client?.processID)) return 'Holds key 42'
        if (!client && actor === 'Node A') return 'Disconnected'
        return 'No lock'
      }),
    }
  },
}
