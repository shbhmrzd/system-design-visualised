# System Design Labs

**Maya sees “Order confirmed.” Why did the warehouse never reserve her shoes?** Follow order #1042 through checkout, a crash and a warehouse reservation. Replay the same crash with and without a transactional outbox.

Five interactive labs run locally with Docker Compose. Each step shows the queries, bound parameters, results and committed rows. You can pause with transactions open, inspect individual components, and replay the experiment with a different failure.

![Tracing a checkout from order confirmation to the warehouse](docs/outbox.png)

## Run locally

Install Docker with Compose v2 and start the Docker engine. The first build downloads the Node.js and PostgreSQL images and npm packages.

```sh
git clone https://github.com/shbhmrzd/system-design-visualised.git
cd system-design-visualised
docker compose up --build
```

Open [localhost:3000](http://localhost:3000). If port 3000 is busy, run `LAB_PORT=3100 docker compose up --build` instead and open [localhost:3100](http://localhost:3100).

Run `docker compose down` to stop the stack. PostgreSQL uses temporary storage and loses the lab data when the database container stops.

## Pick a question

| Lab | Experiment | What to check |
| --- | --- | --- |
| [Transactional outbox](http://localhost:3000/#outbox) | Block, skip, retry, roll back or crash a worker | Which jobs remain eligible? Can three jobs produce four messages? |
| [Idempotent consumer](http://localhost:3000/#consumer) | Deliver the same credit twice with and without a receipt | Does the account end at 50 or 100? |
| [Isolation levels](http://localhost:3000/#isolation) | Compare read committed with repeatable read | Can two reads in one transaction disagree? |
| [Optimistic locking](http://localhost:3000/#optimistic) | Let two buyers compute from the same stock count | Does a stale write silently lose a sale? |
| [Leader election](http://localhost:3000/#election) | Compare session and transaction advisory locks | When can the second node take over? |

## Start with the outbox

The warehouse only knows about orders that reach its subscription. Saving a purchase and telling the warehouse are separate operations. Try both paths in the checkout story.

- **Without outbox** saves the order, then loses the service connection before it sends a message. Look for one order and no reservation.
- **With outbox** commits a pending job alongside the order. The same crash leaves work for another process. Follow job 1 from the worker to the broker. At step 5, the job is sent but the warehouse has no reservation yet. At step 6, the warehouse consumes the message and reserves a pair.
- **Crash after publish** delivers the same event twice. Open the last step’s SQL to see the first reservation succeed and the second insert affect zero rows. The warehouse uses the event ID as a unique key.

### Follow a handoff

Choose **Follow order #1042** to bring the diagram, payload, executed SQL and table changes into view. Select **Run** for automatic playback or **Step** to advance one part of the story. Watch the message count at step 4. At step 5 the worker sends an update back to PostgreSQL and releases its lock. The broker already has a message, but the warehouse still has no reservation.

![Worker 1 updates the job after the broker accepts order 1042](docs/handoff.png)

A step can include several handoffs. The arrows beside the payload move between them. The pause button freezes the animation, and the circular arrow replays that step from memory. **Reset** or **Replay** in the top toolbar starts a new database run. **SQL details** explains the individual statements and shows their returned rows.

The animation plays back recorded activity. PostgreSQL runs the step first. A separate connection reads committed rows after each handoff, and the lab compares those snapshots to show inserts and before-and-after values. Locks appear separately because taking a lock does not write a new job status. Playback timing is for reading, not a latency measurement.

Click a component to see its responsibilities and activity. Choose any completed step in **Order trace** to review the diagram, query results and table contents at that point. Moving through recorded steps does not replay writes. **Return to latest** resumes at the live database state.

## Explore the worker pool

1. **Select Happy path and open View schema.** Inspect the orders, jobs and messages tables and the partial index for runnable jobs. The lab has already executed the first step. Open **SQL details** to see the business transaction that wrote the orders and jobs.
2. **Step twice.** Worker 1 holds a row lock. Workers 2 and 3 run the same query against separate PostgreSQL sessions. Click the worker pool to inspect assignments. Look at **Messages** after the last step and compare delivery order with job IDs.
3. **Switch to Lock contention.** Worker 2 tries plain `FOR UPDATE`. Even with two free rows it hits the 350 ms lock timeout. Open **SQL details** and compare with the next step, which adds `SKIP LOCKED`.
4. **Compare Retry with backoff and Permanent failure.** Watch the immediate polls return zero rows. The clock advances by one second, then two. A third rejection parks the job as dead. Click its row to see the error.
5. **Compare Worker crash and Crash after publish.** In both cases a supervisor terminates a real PostgreSQL worker session. Only the second case leaves a message behind for job 1. After recovery, count how often that ID appears. Try the idempotent consumer next.
6. **Try Transaction rollback.** Inspect the results of the insert before rollback. Check both tables after rollback. A returned row alone does not prove a commit.

**Run** advances automatically. **Pause** or open an inspector to stop playback. The **Order trace** retains the SQL and results for earlier steps. **Reset** starts a fresh run of the selected scenario.

## What the experiment models

- PostgreSQL 17 executes the DDL, transactions, row locks, advisory locks and session termination. Workers are independent database connections coordinated by one Node.js process. Steps deliberately control their interleaving for repeatable results.
- The message broker is a stand-in. A separate database session commits a row in `messages` independently of the worker. Scenarios inject broker rejections and missing acknowledgments. The lab does not run a network broker.
- The warehouse is a database session consuming the recorded messages. The example store sells one pair per order. A row in `reservations` represents the warehouse action. The checkout comparison and duplicate-delivery scenario run this consumer. The other worker experiments stop at the broker.
- The jobs inspector overlays the lock holder on committed state. PostgreSQL does not store a `locked` job status. Attempts count committed outcomes, so a crash can leave no trace in that counter. Retry eligibility uses a logical clock, independent of playback speed.
- This relay holds a transaction open through publication to make the failure boundary visible. Long broker calls can tie up connections and row locks. A short claim transaction with leases would require expiry, renewal and stale-worker handling. Either design needs idempotent consumers for duplicate delivery.

## Inspect the database directly

While a run is open, copy its generated schema name from **View schema**. In another terminal, run the following command.

```sh
docker compose exec db psql -U lab -d design_labs
```

Replace `lab_...` with the copied name. The inspector reads committed rows through a separate connection, just like this query.

```sql
SET search_path TO lab_...;
SELECT * FROM jobs ORDER BY id;
SELECT * FROM messages ORDER BY seq;
```

Each run gets its own schema. Resetting drops it. Idle runs expire after 15 minutes. The server limits the number of open runs to 12. The stack is for local learning with disposable data. Keep it on loopback and use the provided database. It has no authentication and intentionally opens long-running transactions and terminates its own sessions.

## Test and develop

Run the integration suite against the running Compose stack.

```sh
docker compose exec app npm test
```

For frontend development with hot reload, install Node.js 24 and use the development Compose override. Stop the full stack first. The override exposes the disposable database on 127.0.0.1 port 55439.

```sh
docker compose -f compose.yaml -f compose.dev.yaml up -d --wait db
npm ci
npm test
npm start
```

In a second terminal run `npm run dev`. Open the Vite URL on port 5173. It forwards API requests to the backend on port 3000. Run `npm run build` to generate production assets. Restart the Node process after backend edits.

## Add an experiment

1. Start with a prediction that can be checked in the inspector. Pair a failure with a control where possible.
2. Define a lab with `ddl`, `scenarios`, `plan(mode)` and `snapshot(run)`. See [the consumer lab](server/concurrency.js) for a small example. Register it in [the engine](server/engine.js).
3. Use `run.query(actor, sql, params)` for recorded actions. Each actor keeps its connection between steps. Use `run.read(sql)` for committed snapshots. Keep SQL server-defined. The browser only requests scenario and step changes.
4. Add the diagram, sidebar entry and guide in [the lab catalog](src/labs.js). Node indices in each step select which parts of the diagram light up.
5. Add [integration tests](tests/labs.test.js) for intermediate states and final outcomes. Run the build and the tests before opening a pull request.

## Future experiments

| Question | Proposed setup |
| --- | --- |
| How much load follows a hot-key expiry? | Redis and a slow origin, comparing cache misses with request coalescing and jitter |
| Which requests get rejected at a window boundary? | Fixed-window and token-bucket rate limiters receiving the same burst |
| Can a successful write disappear on refresh? | Delayed PostgreSQL replica and read-your-writes routing |
| Can one slow dependency exhaust an otherwise healthy service? | Bounded connection pool, timeouts and a circuit breaker with half-open probes |
| What happens when compensation itself is retried? | An order saga with inventory reservation, payment failure and an idempotent release |
