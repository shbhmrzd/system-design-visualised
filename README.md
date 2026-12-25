# System Design Labs

**Maya sees “Order confirmed.” Why did the warehouse never reserve her shoes?** Follow order #1042 through checkout, a crash and a warehouse reservation. Replay the same crash with and without a transactional outbox.

Ten interactive labs run locally with Docker Compose. The guided steps show queries, bound parameters, results and committed rows. The optional three-broker Kafka cluster lets you watch consumer rebalances, partition lag, leader elections and replica recovery. You can pause with transactions open, inspect individual components, and replay the experiment with a different failure.

![Tracing a checkout from order confirmation to the warehouse](docs/outbox.png)

## Run locally

Install Docker with Compose v2 and start the Docker engine. The first build downloads the Node.js and PostgreSQL images and npm packages.

```sh
git clone https://github.com/shbhmrzd/system-design-visualised.git
cd system-design-visualised
docker compose up --build
```

Open [localhost:3000](http://localhost:3000). If port 3000 is busy, run `LAB_PORT=3100 docker compose up --build` instead and open [localhost:3100](http://localhost:3100).

To try a real broker, see [Live Kafka](#live-kafka). Run `docker compose down` to stop the default stack. PostgreSQL uses temporary storage and loses the lab data when the database container stops.

### Which services do I need?

The default Compose stack starts the Node app and PostgreSQL for all ten labs. Every guided walkthrough works without Redis, Kafka or a JDK. The optional Kafka profile adds three brokers for live consumer and replication experiments.

| Lab | What runs locally |
| --- | --- |
| Outbox and idempotent consumer | Independent PostgreSQL sessions commit the order, broker records and consumer effects. Tables stand in for a message broker. |
| Flink aggregation | Captured Flink results drive live PostgreSQL dashboard updates. Only regenerating the recording requires a JDK and the Flink image. |
| Hot keys and backpressure | The guided sale uses PostgreSQL and a scripted clock. Live Kafka and Replication share a three-broker cluster, a producer and separate Node consumer processes. |
| Cache stampede and rate limiting | PostgreSQL holds cache entries and quotas. Node shares an in-flight lookup in the stampede experiment. |
| Feed fanout, isolation, optimistic locking and leader election | PostgreSQL executes the feed queries, transactions, version checks and advisory locks. |

## Pick a question

| Lab | Experiment | What to check |
| --- | --- | --- |
| [Transactional outbox](http://localhost:3000/#outbox) | Block, skip, retry, roll back or crash a worker | Which jobs remain eligible? Can three jobs produce four messages? |
| [Idempotent consumer](http://localhost:3000/#consumer) | Deliver the same credit twice with and without a receipt | Does the account end at 50 or 100? |
| [Flink aggregation](http://localhost:3000/#aggregation) | Replay the same sales with zero or five seconds of allowed lateness | Why does the first total change from $60 to $75 in just one run? |
| [Hot keys and backpressure](http://localhost:3000/#hotkeys) | Replay one flash sale with four workers, eight workers and a split key | Why do four extra workers leave the same 16 orders waiting? |
| [Feed fanout](http://localhost:3000/#fanout) | Publish one restock update to eight followers | Do two readers need eight prepared feed rows? |
| [Cache stampede](http://localhost:3000/#stampede) | Expire one price just as six shoppers arrive | Can one product lookup serve six cache misses? |
| [Rate limiting](http://localhost:3000/#limiting) | Replay seven stock checks through a fixed window and a token bucket | How many calls reach the stock API at the reset? |
| [Isolation levels](http://localhost:3000/#isolation) | Compare read committed with repeatable read | Can two reads in one transaction disagree? |
| [Optimistic locking](http://localhost:3000/#optimistic) | Let two buyers compute from the same stock count | Does a stale write silently lose a sale? |
| [Leader election](http://localhost:3000/#election) | Compare session and transaction advisory locks | When can the second node take over? |

## Learn by comparing two runs

In the guided scenarios, predict the answer to **Up next** before clicking **Step**. Use **Previous step** to review a recorded result. **Compare with** runs the same problem with one design choice changed, then shows both measured outcomes together. The comparison lasts until you reload the page.

### When should a sales total be final?

Open [Flink aggregation](http://localhost:3000/#aggregation). The store manager watches a ten-second sales dashboard. The cards are in **arrival order**. The second printed beside each dollar amount is **event time**, when the register made the sale.

1. Two registers report $40 at second 2 and $20 at second 8. The window has $60. The dashboard is still empty.
2. A watermark reaches second 10. This is the stream’s estimate of progress. Both policies publish $60 for the same shop and window.
3. An offline register sends a $15 receipt stamped second 6. **No lateness** has already cleared the window. **Allow 5 seconds** keeps it and emits a revised $75. Inspect the SQL. The dashboard replaces its existing row, since adding $60 and $75 would count the early sales twice.
4. At watermark 16, both policies have cleared the window. A $5 receipt stamped second 9 goes to **Late sales**. Add the amounts there to the dashboard total. Both runs should account for $80.

![The dashboard replaces $60 with $75 after the delayed sale arrives](docs/flink-aggregation.png)

The app replays [recorded output](server/flink-results.json) from a [real Apache Flink job](flink/SalesWindows.java). PostgreSQL executes the dashboard upserts and records arrivals and side outputs as you step. The small example has one shop, one partition, explicit watermarks and a single ten-second window. It illustrates [event time](https://nightlies.apache.org/flink/flink-docs-stable/docs/concepts/time/) and [late firings](https://nightlies.apache.org/flink/flink-docs-stable/docs/dev/datastream/operators/windows/). It does not measure cluster performance.

To reproduce the recording, install a JDK with `javac` 17 or newer and start Docker. The optional script uses the pinned Flink 2.3.0 image for the compiler classpath and runs both policies locally in streaming mode. The normal app needs only Docker Compose.

```sh
sh flink/replay.sh > /tmp/sales-replay.json
diff -u server/flink-results.json /tmp/sales-replay.json
```

### Why does the dashboard fall behind with spare capacity?

Open [Hot keys and backpressure](http://localhost:3000/#hotkeys). A sale lasts four seconds. Every second, eight people order Blue shoes, and one each orders Red, Gold and Mint. Each of four workers can count four orders per second. The pool has 16 slots, yet it only counts seven of the 11 arrivals each second.

1. **Follow the blue dots.** Moving dots represent orders admitted this second. Dots at the source are still waiting. The router groups orders by product. Blue always goes to P0. Its owner counts four orders per second, oldest first. The other three workers each handle just one.
2. **Select P0 and step twice.** Its eight waiting slots fill at second 2. At second 3 only four slots free up. Four new orders have to stay at the source. This is backpressure. Lag includes the orders waiting in the buffer and upstream.
3. **Add 4 workers** at the end of the sale. The lab replays the original 44 orders. With a single owner per partition, the new workers get no assignment. Even creating more partitions would still send all orders for the same unsplit product to one of them.
4. **Split hot key** and inspect **Partials**. The router uses `(order_id - 1) % 4` to give Blue four separate keys and maps each to a different partition. Each worker now sees two Blue orders per second. Sum the four partial counts of eight to recover all 32 Blue orders. Select a completed run to compare snapshots.

![P0 is full while the extra four workers wait for an assignment](docs/hot-keys.png)

| Run | Counted at 4s | In buffers | Held upstream |
| --- | ---: | ---: | ---: |
| Product key, 4 workers | 28 | 8 | 8 |
| Product key, 8 workers | 28 | 8 | 8 |
| Split Blue, 4 workers | 44 | 0 | 0 |

[PostgreSQL queries](server/hotkeys.js) route the orders, advance the queues and merge the counts. This is a deterministic model with separate source queues, independent flow control and one owner per partition. The rates are illustrative. A shared channel could also stall unrelated keys. Splitting suits mergeable aggregates such as counts. It gives up a single processing order for all Blue events, so it cannot by itself enforce a stock limit across the four owners.

### Live Kafka

Start the optional Kafka profile from the repository root. It adds three Apache Kafka 3.9.1 nodes. Each acts as a broker and KRaft controller. The brokers are accessible only on the Compose network. No host Kafka installation, Docker socket mount or extra host port is needed.

```sh
docker compose --profile kafka up -d --build --wait
```

Open [Hot keys → Live Kafka](http://localhost:3000/#hotkeys/kafka). Each visit creates a new four-partition topic and a consumer group with two members. The producer sends eleven orders per batch, roughly once a second for 30 batches. Each consumer processes one record at a time with a 250 ms delay. The browser samples the broker about once a second.

1. **Inspect P0.** The end offset is the next position in the log. The committed offset is the next position the group will read after a handoff. For example, end 56 and commit 19 mean 37 records of lag. A dash means there is no commit yet. This group starts at the beginning. Select any partition to see the last order delivered to a consumer and its actual offset.
2. **Add consumers.** Watch which partitions change owners. A fifth consumer gets no work with only four partitions. Even with one consumer per partition, P0 gets eight new Blue orders per batch and its owner can handle at most about four per second.
3. **Kill P0’s owner.** The server terminates that consumer process abruptly. Kafka may still report a stable group while the member stops heartbeating. After the seven-second session timeout the remaining members can rebalance. Watch the owner column and group history. A delivery that was in progress before its offset was committed can repeat.
4. **Split Blue.** The producer explicitly routes keys `Blue:0` through `Blue:3` to matching partitions. New batches now distribute as 2, 3, 3 and 3. Existing records stay in their original logs. Pause orders to drain lag, use **Send 11** for one batch or **Start stream** for another sale.
5. **Kill every consumer.** Keep sending orders. Once the group is empty, add one member and watch it resume from the group's commits. In this lab Kafka retains the backlog. Rising consumer lag alone does not stop the producer. Compare that behavior with the guided sale’s bounded buffers.

![The owner of P0 has stopped heartbeating while Kafka still reports the old assignment](docs/live-kafka.png)

The [producer and admin client](server/kafka.js) read [KafkaJS group descriptions, topic offsets and committed offsets](https://kafka.js.org/docs/admin). The [consumer](server/kafka-consumer.js) reports deliveries separately. The totals are sampled across requests, so a commit can appear one refresh after delivery. A rebalance can also finish between polls. The group history records changes between observed assignments.

Use **Reset** for a new topic. The server supports up to six running consumers per live session and three concurrent Kafka labs. Leaving the view closes the session and schedules cleanup of its topic. Sessions without a browser poll expire after two minutes. This is a disposable local cluster for learning. The three brokers share the same Docker host.

To verify against the broker, copy the group name from the page and substitute it for `sales-xxxxxxxx` while the page is open.

```sh
docker compose exec kafka /opt/kafka/bin/kafka-consumer-groups.sh --bootstrap-server kafka:9092 --group sales-xxxxxxxx --describe
```

### Broker replication and failover

Open [Hot keys → Replication](http://localhost:3000/#hotkeys/replication) after starting the Kafka profile above. Switch between **Live Kafka** and **Replication** to inspect the same topic. A broker leader accepts writes for a partition. A consumer group chooses which member reads it. Those are separate assignments.

1. Find the crown in the P0 row. Each row has a leader and two followers. **ISR** is the set of replicas Kafka considers in sync, including the leader. The order count is the partition’s log end. The [metadata reader](server/brokers.js) reports replica membership. Kafka can mark a follower in sync even when it is a few records behind.
2. **Kill** the broker leading P0. Watch the broker go offline. Kafka can briefly report the previous leader until it detects the failure. Writes can pause. Check the history for the new leader and a change from 3/3 to 2/3 in sync. Every partition has a copy on each broker, so losing one broker affects all four rows.
3. **Send 11** while the stream is paused or keep streaming. The topic requires at least two in-sync replicas and the producer uses `acks=all`. Both remaining replicas must acknowledge writes. With only one available, this configuration could no longer accept writes.
4. **Restart** the broker. It reuses its logs, fetches missing orders and rejoins the ISR. The current leader can keep serving the partition. Check that all four rows return to 3/3. A small backlog can catch up between browser refreshes.

![Kafka elects a new partition leader and continues serving orders with two in-sync copies](docs/kafka-replication.png)

**This outage affects every Kafka session on this Compose stack.** The [supervisor](kafka/broker.sh) kills only the selected Kafka JVM. Its container stays alive, keeping its log directory. The app can request one outage at a time through a private control volume. Closing the originating lab requests recovery. A two-minute timeout also releases the broker. Docker may report an intentionally stopped broker as unhealthy until it restarts.

To inspect Kafka directly, substitute the topic name shown in the view for `orders-xxxxxxxx`. Run the command in any healthy broker container.

```sh
docker compose exec kafka /opt/kafka/bin/kafka-topics.sh --bootstrap-server kafka:9092,kafka-2:9092,kafka-3:9092 --topic orders-xxxxxxxx --describe
```

Run `docker compose --profile kafka down` to stop the entire stack including the three brokers.

### When does a feed do its work?

Open [Feed fanout](http://localhost:3000/#fanout). Stride writes the restock announcement once. In **Fanout on write**, one SQL statement inserts eight reader-to-post references. Watch Maya and Leo open the app. Six pointers remain unread. In **Fanout on read**, each visit finds posts by joining the follower graph with the authors’ posts. Compare **Views** to verify that both readers get the same post. Views is an audit log and its rows are excluded from the feed write count.

Try changing the audience in your head. If a shop has a million followers, how long can the last reader wait for their feed to update? A hybrid could prepare most feeds and merge posts from popular accounts during reads. The [Twitter timeline case study](https://blogs.vmware.com/tanzu/case-study-staple-yourself-to-a-tweet-to-understand-30-billion-redis-updates-per-day/) describes the production fanout problem. This lab makes the row counts and joins visible in PostgreSQL.

### What happens at a popular cache entry’s expiry?

Open [Cache stampede](http://localhost:3000/#stampede). Six requests check the same expired price before anyone has filled the cache. **Independent loads** starts six separate product queries. **Share one load** lets five callers await the first caller’s promise. The seventh shopper arrives later and sees a cache hit in both cases.

The cache is a PostgreSQL table with a scripted clock. Lookups use separate database sessions and **Origin reads** records the work. The shared promise only coordinates callers in one Node process. Consider what happens with ten replicas. [Cloudflare’s cache expiry experiment](https://blog.cloudflare.com/sometimes-i-cache/) explores how to protect the origin when many callers need a refresh.

### Experiment with rate limiting

Open [Rate limiting](http://localhost:3000/#limiting). **Side by side** starts with three slots and three tokens. Set a burst size from 1 to 10 and select **Send burst**. The same shopper sends the same requests to both policies at one lab timestamp. Each check mark is an allowed request and each cross is a rejection.

Select **Try boundary** to jump to a full allowance just before a reset. The demo sends three requests one second before the reset, sends three more at the reset and pauses. The fixed window admits all six. The bucket admits three, then holds half a token. Press **+1s** and send a single request. Which policy admits it?

![Side-by-side fixed window and token bucket after the boundary demo](docs/burst-comparison.png)

The clock pauses while simultaneous results animate and while you inspect SQL. **+1s** also pauses it. Between bursts, the browser projects the refill from the last committed balance. PostgreSQL computes the exact refill on the next burst and runs a conditional update per request. **Burst history** keeps the last 12 bursts and their SQL. Reset starts a fresh experiment.

For a guided walkthrough, choose **Fixed window** or **Token bucket** in the scenario menu. One shopper checks stock three times at second 5, three more times at second 6 and once at second 7. Both policies allow an average of one call every two seconds over the long run. Their burst behavior differs.

- A **fixed window** resets all three slots at second 6. All six calls in the first two bursts pass, then the final request is throttled.
- A **token bucket** starts with three tokens and earns half a token each second. The second burst arrives too early. One full token is available for the final request.

PostgreSQL applies each conditional quota update. The lab uses a scripted clock and records modeled HTTP responses. In the guided walkthrough, the requests table shows 200 for an allowed call and 429 for a rejected one.

![Seven requests under a token bucket compared with the fixed window](docs/rate-limiting.png)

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

## Run a live shoe sale

Open **Live queue** in the outbox toolbar. Six customers check out and two workers start immediately. Each order creates a delivery job for the warehouse. By default, the broker rejects the first attempt for jobs 3, 6, 9 and so on.

**Can the team keep up?** Set **Stream** to **0.5 orders/s**. One customer checks out every two seconds. Each successful job takes about six seconds, so two workers can send at most about one job every three seconds. Wait 20 seconds, then raise the pool to six. Keep the arrival rate fixed. The queue should start shrinking even while customers continue to arrive. Latency can stay high because those first completions include time spent waiting.

![A live order stream with worker changes marked on four graphs](docs/live-queue.png)

The graphs share the last minute of server time. Dashed lines mark changes in the requested worker count. Hover to compare the same instant across all four.

| Graph | What it measures |
| --- | --- |
| Queue depth | Jobs waiting for a worker, including backoff. Locked jobs are already in progress. |
| Throughput | Jobs committed as sent in the last 10 seconds, divided by 10. A duplicate message does not count twice. |
| Retries | Repeat claims in the last 10 seconds, including claims after a worker crash. |
| Avg latency | Mean time from checkout to the sent commit for jobs completed in the last 10 seconds. A gap means no jobs finished. |

Set **Stream** to **Off** to stop new arrivals while existing jobs finish. You can still add batches manually.

1. **Build a backlog.** Add 1–10 orders at a time. Turn the worker count down to zero. Busy workers finish their current job and stop. At 200 unfinished jobs the lab pauses new arrivals. They resume as capacity returns.
2. **Scale back up.** Increase the pool to six. Compare **Queued** with **Locked**. Each worker claims one eligible job with `SKIP LOCKED`. **Kill** ends its session immediately. The slot restarts after three seconds if still in the pool.
3. **Trigger retries.** Choose **Reject all** to simulate an outage. Jobs in **Backoff** wait at least three seconds, then six, rounded up to the next whole second on the server clock. Other jobs can move ahead. Switch to **Accept all** to recover. A third rejection parks the job as **Dead**.
4. **Follow one order.** Click a queued order or choose its ID in **Event trace**. Select a handoff to pin the payload, SQL and row changes while the sale continues. **Follow latest** resumes tracking. The list shows the latest 100 matching events from up to 1,200 retained handoffs.

To keep long experiments responsive, the inspector keeps unfinished orders and recent history. Once the warehouse has caught up and at least 150 jobs are terminal, the next checkout retires the oldest 50 terminal jobs and their related records. Counters keep their totals for the whole run.

The server schedules transitions on a timer and keeps separate PostgreSQL transactions open across ticks. Processing and acknowledgment delays are deliberate so the locks and crash window are visible. The browser polls for updates while work is active. These timings illustrate queue behavior and do not measure PostgreSQL throughput.

### When should we move beyond PostgreSQL?

Open the [scale decision guide](docs/scale-decision.png) below the graphs. **Lab ceiling** divides the requested worker count by the six-second hold time. It assumes every worker is online, every job succeeds immediately on its first attempt and there is always work available. **Oldest open** measures elapsed time since checkout for the oldest job still waiting, retrying or locked. A crash leaves that clock running. Sent and dead jobs leave the calculation, so check the dead count too.

Use a checkout latency target and a reservation deadline to find the limit for your workload. For example, suppose a load test sustains 80 jobs/s while 95% of checkouts finish within 200 ms. Starting with an empty queue, one minute at 100 orders/s creates 1,200 extra jobs. At 80/s, those jobs represent about 15 seconds of work for an order joining the back of a FIFO queue. If traffic falls to 40/s, the entire backlog clears in 30 seconds. This example assumes constant rates, one job per order and no retries. Real deliveries can arrive out of order.

1. **Isolate the bottleneck.** Keep arrivals steady. Increase workers and check whether throughput rises and the oldest open job gets younger. Fix downstream rejections first. A dedicated queue cannot make a slow warehouse faster.
2. **Test the shared database.** Replay peak demand in a test environment with the relay active and paused. Compare checkout p95, [claim query timings](https://www.postgresql.org/docs/17/pgstatstatements.html), connection pool waits, [database waits and I/O](https://www.postgresql.org/docs/17/monitoring-stats.html) and [vacuum activity](https://www.postgresql.org/docs/17/routine-vacuuming.html). Test the ready-job index, transaction duration and retention. Keep PostgreSQL when both targets hold through the burst and recovery.
3. **Test a dedicated queue if delivery still harms checkout.** Keep the [transactional outbox](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html). Relay committed events to a queue such as Amazon SQS. Consumers can retry away from the primary database, but the relay still needs enough capacity. Monitor queue age, tune [visibility timeouts](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-visibility-timeout.html) and deduplicate by job ID. The diagram in the decision guide is a proposed production design. The local experiment uses no cloud resources.

## Kill a worker mid-delivery

![Three workers holding separate jobs with the claim query and row lock visible](docs/worker-pool.png)

Select **Try 3 workers** beside the worker cards. This starts a fresh run with three orders and pauses after each worker has claimed a different row. Select the pool in the diagram to collapse or expand the cards. The information button shows each open PostgreSQL session ID.

1. Kill **Worker 2** while it says **Processing**. The server terminates that run’s database connection. PostgreSQL rolls back its transaction and frees job 2. The other workers retain their locks.
2. Select **Step** to examine recovery one operation at a time, or **Run recovery** to watch it play out. When the survivors are busy, one finishes its current job before polling again. Watch for the same job ID under a different worker. If you kill all three, the lab opens a replacement connection.
3. Reset and try killing a worker marked **Published**. The broker keeps its committed message. The replacement can deliver that event again. With one such crash, the pool produces four messages and three reservations.

Kill is only available on live locks. Reviewing a recorded step or intermediate handoff cannot terminate a session. Injecting a crash replaces the remaining scripted steps with recovery from the current jobs and surviving transactions. The lab scheduler runs the surviving workers in a deterministic order so you can trace each change.

## Explore the worker pool

1. **Select Happy path and open View schema.** Inspect the orders, jobs and messages tables and the partial index for runnable jobs. The lab has already executed the first step. Open **SQL details** to see the business transaction that wrote the orders and jobs.
2. **Step twice.** Worker 1 holds a row lock. Workers 2 and 3 run the same query against separate PostgreSQL sessions. Inspect assignments in the expanded worker cards. Look at **Messages** after the last step and compare delivery order with job IDs.
3. **Switch to Lock contention.** Worker 2 tries plain `FOR UPDATE`. Even with two free rows it hits the 350 ms lock timeout. Open **SQL details** and compare with the next step, which adds `SKIP LOCKED`.
4. **Compare Retry with backoff and Permanent failure.** Watch the immediate polls return zero rows. The clock advances by one second, then two. A third rejection parks the job as dead. Click its row to see the error.
5. **Compare Worker crash and Crash after publish.** In both cases a supervisor terminates a real PostgreSQL worker session. Only the second case leaves a message behind for job 1. After recovery, count how often that ID appears. Try the idempotent consumer next.
6. **Try Transaction rollback.** Inspect the results of the insert before rollback. Check both tables after rollback. A returned row alone does not prove a commit.

**Run** advances automatically. **Pause** or open an inspector to stop playback. The **Order trace** retains the SQL and results for earlier steps. **Reset** starts a fresh run of the selected scenario.

## What the experiment models

- PostgreSQL 17 executes the DDL, transactions, row locks, advisory locks and session termination. Workers are independent database connections coordinated by one Node.js process. Steps deliberately control their interleaving for repeatable results.
- The message broker is a stand-in. A separate database session commits a row in `messages` independently of the worker. Scenarios inject broker rejections and missing acknowledgments. The lab does not run a network broker.
- The warehouse is a database session consuming the recorded messages. The example store sells one pair per order. A row in `reservations` represents the warehouse action. The checkout comparison, worker pool, live queue and duplicate-delivery scenarios run this consumer. The other worker experiments stop at the broker.
- The jobs inspector overlays the lock holder on committed state. PostgreSQL does not store a `locked` job status. Attempts count committed outcomes, so a crash can leave no trace in that counter. Guided scenarios use a logical clock. Live queue uses elapsed server time.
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

Each PostgreSQL run gets its own schema. Resetting drops it. Idle runs expire after 15 minutes. The server limits the number of open runs to 12. The stack is for local learning with disposable data. Keep it on loopback and use the provided database. It has no authentication and intentionally opens long-running transactions and terminates its own sessions.

## Test and develop

Run the integration suite against the running Compose stack.

```sh
docker compose exec app npm test
```

With the Kafka profile running, include the broker integration test. It exercises assignment, a hard kill, offset recovery, an empty group and split-key routing on a disposable topic.

```sh
docker compose exec -T -e TEST_KAFKA=1 app npm test
```

To also run the failover test, use the following command on a disposable cluster. It deliberately kills a broker, verifies that writes continue, then restarts the broker and checks every replica.

```sh
docker compose exec -T -e TEST_KAFKA=1 -e TEST_BROKER_FAILURE=1 app npm test
```

Node 24 can print a `TimeoutNegativeWarning` when KafkaJS 2.2.4 schedules a request queue check. Node clamps that delay to 1 ms. The broker test checks the actual assignments and offsets after a crash.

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
4. Add the diagram, sidebar entry and guide in [the lab catalog](src/labs.js). Node indices in each step select which parts of the diagram light up. For paired scenarios, define the visible evidence and outcome in [Patterns.jsx](src/Patterns.jsx).
5. Add [integration tests](tests/labs.test.js) for intermediate states and final outcomes. Run the build and the tests before opening a pull request.

## Future experiments

| Question | Proposed setup |
| --- | --- |
| How many cached products move when a server joins? | Compare modulo routing and consistent hashing, then count cold misses |
| Why is a sold-out shoe still in search? | Pause a change data capture stream, then replay inventory changes into a search index from a saved offset |
| Can a successful write disappear on refresh? | Delayed PostgreSQL replica and read-your-writes routing |
| Can one slow dependency exhaust an otherwise healthy service? | Bounded connection pool, timeouts and a circuit breaker with half-open probes |
| What happens when compensation itself is retried? | An order saga with inventory reservation, payment failure and an idempotent release |
