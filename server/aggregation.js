import replay from './flink-results.json' with { type: 'json' }

// The replay is one event-time window. The first watermark fires it, then
// every admitted late sale causes another firing. Flink supplies both streams.
export const aggregation = {
  scenarios: { strict: 'No lateness', grace: 'Allow 5 seconds' },
  ddl: `CREATE TABLE arrivals (
    id integer PRIMARY KEY,
    event_s integer,
    dollars integer,
    watermark_s integer,
    outcome text NOT NULL
  );
  CREATE TABLE dashboard (
    shop text,
    start_s integer,
    total integer NOT NULL,
    PRIMARY KEY (shop, start_s)
  );
  CREATE TABLE late_sales (
    arrival_id integer PRIMARY KEY REFERENCES arrivals(id),
    dollars integer NOT NULL
  );`,
  plan(mode) {
    const { grace, totals, lateIds } = replay[mode]
    const correction = totals[1]
    const story = [
      [
        'A register reports a $40 sale',
        'The shop wants sales totals every ten seconds. This sale happened at second 2, so Flink adds it to the first window, from 0 up to 10 seconds. The dashboard has no result yet.',
      ],
      [
        'A second register reports $20',
        'This sale happened at second 8. Flink groups both sales by shop and window. The running sum is $60, but the window is still open.',
        'Will the dashboard show $60 as soon as the second sale arrives?',
      ],
      [
        'The watermark reaches 10 seconds',
        `A watermark tells Flink how far the source believes event time has progressed. It triggers the first $60 result. ${grace ? 'Flink keeps the window for five more seconds of event time so it can revise that result.' : 'With no allowed lateness, Flink discards the window state immediately.'}`,
        'What tells Flink to publish the first total?',
      ],
      [
        'An offline register reconnects',
        correction
          ? 'The $15 sale happened at second 6. The watermark is still 10, so the window can accept it. Flink emits $75. The dashboard replaces $60 with $75 under the same key. Adding both results would show $135.'
          : 'The $15 sale happened at second 6, before the window ended. Its state is already gone. Flink routes the sale to a side output for reconciliation. The dashboard stays at $60.',
        'A sale from second 6 arrives now. Can it change the published total?',
      ],
      [
        'The watermark advances to 16 seconds',
        grace
          ? 'The watermark has passed the five-second allowance. Flink removes the window state. The dashboard keeps the last result.'
          : 'The first window was already cleared. Progress alone produces no new sales total.',
        'Does advancing event time publish the same total again?',
      ],
      [
        'A final $5 sale arrives from second 9',
        'Both policies have cleared the window by now. The sale goes to the side output. Open Late sales to see what a reconciliation job still needs to process.',
        'Can a sale from second 9 still change the first window?',
        `The registers took $80. The dashboard shows $${totals.at(-1)}. Longer allowances retain more state and require a sink that can handle corrections. Keep late sales for reconciliation.`,
      ],
    ]
    let emitted = 0
    return replay.events.map(({ second, amount, watermark }, i) => {
      const [title, detail, preview, takeaway] = story[i]
      const id = i + 1
      const late = lateIds.includes(id)
      const fires = watermark === 10 || (amount && emitted > 0 && !late)
      const total = fires ? totals[emitted++] : null
      const outcome = late
        ? 'Side output'
        : fires
          ? emitted === 1
            ? 'Published'
            : 'Corrected'
          : watermark
            ? 'Closed'
            : 'Counted'
      return {
        title,
        detail,
        preview,
        takeaway,
        active: fires ? [0, 1, 2] : [0, 1],
        async execute(s) {
          s.time = id
          await s.query(
            'Flink replay',
            `INSERT INTO arrivals (id, event_s, dollars, watermark_s, outcome)
VALUES ($1, $2, $3, $4, $5) RETURNING *;`,
            [id, second ?? null, amount ?? null, watermark ?? null, outcome],
          )
          if (late)
            await s.query(
              'Side output',
              `INSERT INTO late_sales (arrival_id, dollars)
VALUES ($1, $2) RETURNING *;`,
              [id, amount],
            )
          if (fires)
            await s.query(
              'Dashboard',
              `INSERT INTO dashboard (shop, start_s, total)
VALUES ('store', 0, $1)
ON CONFLICT (shop, start_s) DO UPDATE
SET total = EXCLUDED.total RETURNING *;`,
              [total],
            )
        },
      }
    })
  },
  async snapshot(s) {
    const arrivals = await s.read('SELECT * FROM arrivals ORDER BY id')
    const dashboard = await s.read('SELECT * FROM dashboard')
    const late = await s.read('SELECT * FROM late_sales ORDER BY arrival_id')
    const mark = arrivals.findLast((a) => a.watermark_s)?.watermark_s
    const last = arrivals.at(-1)
    const sum = arrivals.reduce((n, a) => n + (a.dollars ?? 0), 0)
    const windowState =
      mark >= 10 + replay[s.scenario].grace
        ? 'State cleared'
        : mark
          ? '$' + dashboard[0].total + ' retained'
          : '$' + sum + ' in window'
    return {
      tables: { Arrivals: arrivals, Dashboard: dashboard, 'Late sales': late },
      stats: [
        last.dollars ? `$${last.dollars} at ${last.event_s}s` : `Watermark ${mark}s`,
        windowState,
        dashboard.length ? '$' + dashboard[0].total : 'Awaiting result',
      ],
    }
  },
}
