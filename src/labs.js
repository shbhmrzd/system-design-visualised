import {
  Gauge,
  Send,
  Fingerprint,
  Layers,
  LockKeyhole,
  Crown,
  Waves,
  Split,
  Network,
  Zap,
} from 'lucide-react'

const sessions = [
  ['api', 'Session A', 'Read / write'],
  ['db', 'PostgreSQL', 'Inventory'],
  ['node', 'Session B', 'Read / write'],
]
export const labs = {
  outbox: {
    title: 'Transactional outbox',
    icon: Send,
    group: 'Messaging',
    subtitle:
      'Follow one purchase from checkout to the warehouse, then replay the same crash without an outbox.',
    nodes: [
      ['api', 'Order service', 'Producer'],
      ['db', 'PostgreSQL', 'Outbox table'],
      ['pool', 'Worker pool', '3 workers'],
      ['mail', 'Message broker', 'Destination'],
    ],
    edges: ['Write', 'Claim', 'Publish'],
    guide: [
      [
        'Follow the data',
        'Use Step for one part of the story or Run for continuous playback. Each moving label follows a recorded handoff. The fields below the diagram identify the data, and the SQL and table changes show what happened to it. Where several handoffs share a step, use the arrows beside the payload to inspect them individually. The circular arrow beside the payload replays only the animation.',
      ],

      [
        'Run a live sale',
        'Live queue starts six orders with two workers. Add more orders while they run, then raise the worker count. Queued jobs are ready to claim. Jobs in backoff must wait for their countdown to end. Click an order to follow its attempts or select an event to pin its SQL. The server keeps processing while you read.',
      ],
      [
        'Find the bottleneck',
        'Choose Live queue, Accept all and 0.5 orders/s. Two workers each hold a job for about six seconds. Together they can send at most about 0.33 jobs/s. Raise the pool to six and watch the age of the oldest open order. Open the scale decision below the graphs for an example of how to test PostgreSQL against a real checkout target.',
      ],
      [
        'Scale down or crash',
        'In Live queue, removing a worker lets it finish the job it owns. Zero workers leaves orders waiting. Kill immediately ends a session and releases its row. The pool replaces the worker after three seconds. Reject all simulates a broker outage. A retry waits at least three seconds, then six, and a third failure parks the job.',
      ],
      [
        'The dual-write problem',
        'If a service commits an order and then publishes an event, a crash between those calls can lose the event. Publishing first risks announcing an order that never commits. The outbox stores both records in one database transaction.',
      ],
      [
        'Kill a worker',
        'Try 3 workers starts a fresh three-order run and pauses after all workers hold a row. Processing means the job is locked. Published means the broker has committed but the lock is still held. Kill either kind of worker to end its actual PostgreSQL session. Step through recovery or select Run recovery. If every worker is busy, a survivor finishes its current job first. If all three are offline the lab starts one replacement.',
      ],
      [
        'Follow the locks',
        'Choose Happy path and step twice. Worker 1 keeps a transaction open while workers 2 and 3 run the same SELECT FOR UPDATE SKIP LOCKED on independent connections. They avoid waiting behind job 1. This improves throughput but gives up strict ordering. Switch to Lock contention to run a blocking query first.',
      ],
      [
        'Read the inspector',
        'Locked is a live overlay from the worker sessions. The committed status stays pending or retry until the worker commits. Attempts count committed outcomes, so a crashed delivery may never increment the counter. Click a row to see all fields.',
      ],
      [
        'Inject a failure',
        'Choose Retry with backoff for two rejections and a successful third attempt. The lab advances a logical clock by 1 and 2 seconds, so pausing never changes the outcome. Permanent failure parks the third rejection as dead. Production retries typically add jitter and a delay cap.',
      ],
      [
        'Where duplicates come from',
        'In Crash after publish, compare Jobs with Messages. Publishing commits on a separate connection before the job is marked sent. A crash here creates a duplicate. Carry the job ID as an idempotency key and store the receipt with the consumer’s side effect.',
      ],
      [
        'What is real?',
        'PostgreSQL runs the transactions, row locks, and backend termination. A separate messages table models a durable broker. Worker steps are deliberately sequenced. Holding locks across a network call is costly. A production relay can claim with a short lease instead, at the cost of expiry and stale-worker handling.',
      ],
    ],
  },
  consumer: {
    title: 'Idempotent consumer',
    icon: Fingerprint,
    group: 'Messaging',
    subtitle:
      'One return, two deliveries. How can Maya get exactly $50 in store credit when the broker retries?',
    nodes: [
      ['mail', 'Message broker', 'At-least-once'],
      ['pool', 'Consumer', 'Credit handler'],
      ['db', 'PostgreSQL', 'Account ledger'],
    ],
    edges: ['Deliver', 'Credit'],
    guide: [
      [
        'Run both scenarios',
        'One credit of 50 arrives twice. Compare the final balance with and without a unique receipt. The deliveries table records what the broker tried.',
      ],
      [
        'The boundary matters',
        'Insert the receipt and apply the credit in the same transaction. If the credit fails, the receipt must roll back too. Use a stable message ID and scope it to the consumer.',
      ],
      [
        'Beyond one database',
        'A local receipt cannot make a remote payment atomic. Forward the idempotency key to a provider that can enforce it. Keep receipts at least as long as redelivery is possible.',
      ],
    ],
  },
  aggregation: {
    title: 'Flink aggregation',
    icon: Waves,
    group: 'Data flow',
    subtitle:
      'A shop tracks sales every ten seconds. One register goes offline. Can a sale from second 6 change a total the manager has already seen?',
    nodes: [
      ['api', 'Registers', 'Sales stream'],
      ['node', 'Flink replay', '10s window'],
      ['db', 'Dashboard', 'PostgreSQL'],
    ],
    roles: [
      'Registers stamp each sale when it happens. The replay also injects watermarks to make progress predictable. An offline register may deliver an older sale after a watermark.',
      'The recorded Flink job groups sales by shop and sums each ten-second window. A watermark can trigger a result even when a register has yet to report every sale.',
      'The dashboard writes one row per shop and window start. A second result for the same window replaces the previous value.',
    ],
    edges: ['Events', 'Upsert'],
    guide: [
      [
        'Read the two clocks',
        'The cards appear in arrival order. The time printed on a sale is when it happened. Watch the $15 sale from second 6 arrive after a sale from second 8 and a watermark at 10.',
      ],
      [
        'Follow the watermark',
        'The first window includes second 0 and excludes second 10. A watermark signals progress in event time. Both policies publish when it crosses the window end. Pausing this replay never advances event time.',
      ],
      [
        'Compare the policies',
        'Allow 5 seconds keeps the state after the first result. An accepted late sale triggers a new total. Inspect Dashboard for a single row and Late sales for anything that still needs reconciliation.',
      ],
      [
        'What runs here?',
        'A recorded Apache Flink 2.3 job supplies the totals and late arrivals. PostgreSQL runs the dashboard writes live. The Arrivals table records the replay. Run sh flink/replay.sh from the repository to reproduce both streams.',
      ],
    ],
  },
  hotkeys: {
    title: 'Hot keys & backpressure',
    icon: Split,
    group: 'Data flow',
    subtitle:
      'A shoe drop sends 11 orders per second to a pool that can count 16. Why does the sales dashboard fall behind?',
    nodes: [
      ['api', 'Checkout', 'Order source'],
      ['node', 'Partitions', 'Keyed workers'],
      ['db', 'Sales dashboard', 'Counts by product'],
    ],
    guide: [
      [
        'Try replication',
        'Live Kafka and Replication share a topic. Each row is one partition. The leader accepts writes and followers copy them. ISR is the set of in-sync replicas, including the leader. The order count is the log end for that partition. Kafka reports membership, not each follower’s exact position.',
      ],
      [
        'Kill a broker',
        'Stop the broker leading P0. Kafka must detect its absence before electing another in-sync replica. Old assignments may remain visible briefly. Look for the leadership change, then send another batch. With a minimum of two in-sync replicas and acknowledgments from all of them, the two remaining brokers can still accept writes.',
      ],
      [
        'Restart and recover',
        'Restart brings the same broker back with its logs. It fetches missed records and rejoins the ISR. The leader can stay on another broker. Every Kafka tab shares these three brokers. The lab allows one outage at a time and requests restart after two minutes or when the session closes.',
      ],
      [
        'Try Live Kafka',
        'Select Live Kafka to start two real consumers in a private group. The producer sends a batch of eleven orders each second for 30 batches. Pause orders to drain the backlog. Send 11 adds one batch while paused. Reset creates a fresh topic and group.',
      ],
      [
        'See a rebalance',
        'Add consumers until each of the four partitions has one owner. A fifth member sits idle. Kill the owner of P0. Kafka may still show it as the owner until the seven-second heartbeat timeout. Watch group history for reassignment and the next commit.',
      ],
      [
        'Read the offsets',
        'The end offset is where the next record will go. The committed offset is where the group will resume. Lag is the difference for this new topic. An empty commit starts at zero. Select a partition to see a real record delivery. An uncommitted delivery can repeat after a crash.',
      ],
      [
        'Compare the two modes',
        'In Live Kafka the broker retains orders while consumers fall behind. Lag alone does not slow the producer here. The guided sale shows backpressure from a bounded buffer. Split Blue in Kafka changes only future records. Old ones stay in place.',
      ],
      [
        'Run a four-second sale',
        'Each dot is one order. Eight Blue orders and one each for Red, Gold and Mint arrive every second. Moving dots show what entered the partition this second. Dots at the source are still waiting. Select a partition to follow the order IDs. Step through the sale, add four workers, then split the hot key. Each replay starts from the same 44 orders.',
      ],
      [
        'Read the buffers',
        'A partition has one worker that counts up to four orders per second, oldest first. Eight more can wait in its buffer. Once full, that partition stops accepting new orders until the worker frees space. The producer keeps the rest upstream. Lag includes both queues.',
      ],
      [
        'Why more workers sit idle',
        'An owner keeps a partition in order. With four partitions, only four workers can own one at a time. Even with more partitions, a routing rule that sends one product to a single destination still concentrates every Blue sale.',
      ],
      [
        'Split only what can be merged',
        'The last run uses (order ID − 1) modulo 4 to choose a suffix for Blue. We map each suffix to a different partition. A real hash can collide. Each partition counts its own orders. The dashboard sums the partial counts by product. This is safe for a count, but operations that depend on order may need one owner.',
      ],
      [
        'What runs in the guided sale?',
        'PostgreSQL stores the source orders, assigns partitions, advances FIFO queues and calculates totals. The lab models a bounded channel per partition and independent source queues with a scripted clock. Worker rates and buffer sizes are teaching choices. No broker or live Flink cluster is involved.',
      ],
    ],
  },
  fanout: {
    title: 'Feed fanout',
    icon: Network,
    group: 'Data flow',
    subtitle:
      'Stride announces a restock to eight followers. Only Maya and Leo open the app. Should the store prepare every feed in advance?',
    nodes: [
      ['api', 'Stride', 'Publisher'],
      ['db', 'PostgreSQL', 'Posts and feeds'],
      ['node', 'Readers', 'Home feed'],
    ],
    roles: [
      'Stride stores the post body once. The post ID can appear in many feeds.',
      'On write, the fanout worker creates a row for each follower. On read, the service joins the follower graph with posts each time someone opens the app.',
      'Maya and Leo see the same post either way. Views records the responses so you can compare them.',
    ],
    edges: ['Publish', 'Read'],
    guide: [
      [
        'Follow post #42',
        'Watch the eight inboxes. A purple #42 is a saved feed pointer. Green means the reader opened the post. Compare the Feed table with Views after both readers visit.',
      ],
      [
        'Where the work happens',
        'On write, each new post can create as many rows as the author has followers. On read, every visit can require merging recent posts from many authors. The lab records each response in Views for inspection.',
      ],
      [
        'A popular account',
        'If a store with a million followers posts, preparing every feed can delay delivery. A hybrid can pull posts from popular accounts when readers visit and combine them with prepared feeds. Choose using audience size, readership, and freshness targets.',
      ],
      [
        'What runs here?',
        'PostgreSQL executes the two paths for the same static follower list. Compare row counts and joins. This small example measures work and leaves out ranking, privacy changes and network latency.',
      ],
    ],
  },
  limiting: {
    title: 'Rate limiting',
    icon: Gauge,
    group: 'Resilience',
    subtitle:
      'Maya refreshes the stock page during a shoe drop. Can a limit of three requests per six seconds let six through in one second?',
    nodes: [
      ['api', 'Shopper', 'Maya'],
      ['db', 'Rate limiter', 'Per shopper'],
      ['node', 'Stock API', 'Availability'],
    ],
    edges: ['Refresh', 'Allow'],
    guide: [
      [
        'Try a burst',
        'Choose Side by side. Each click sends the same burst to both policies. Pause the lab clock and advance it by one second to see half a token refill. Try boundary starts with full quotas, sends three requests on each side of a reset and pauses. Reset clears the experiment.',
      ],
      [
        'Reading the bucket',
        'A full coin pays for one stock check. The clock stops briefly to show each decision in a simultaneous burst. Between bursts the bucket projects its balance. PostgreSQL calculates the exact refill from elapsed lab time when the next request arrives. Select a burst to inspect its SQL.',
      ],
      [
        'Same traffic, two policies',
        'One shopper sends three requests at second 5, three at second 6 and one at second 7. Run both policies. Green 200 means the request reached the stock API. A 429 means the limiter rejected it.',
      ],
      [
        'Fixed window',
        'Each six-second block has a fresh allowance of three requests. This is easy to implement, but two adjacent blocks can produce a burst around the reset.',
      ],
      [
        'Token bucket',
        'Each request spends one token. The bucket holds up to three and earns half a token each second. A 429 preserves any partial token. Capacity sets the immediate burst and refill controls the long-run rate.',
      ],
      [
        'What runs here?',
        'PostgreSQL updates one quota row per shopper. A conditional update spends only if enough allowance remains. The lab clock jumps between bursts, and the requests table records the modeled HTTP outcomes. No external API is called.',
      ],
    ],
  },
  stampede: {
    title: 'Cache stampede',
    icon: Zap,
    group: 'Resilience',
    subtitle:
      'Six shoppers open the same shoe page as its cached price expires. Can they share one trip to the database?',
    nodes: [
      ['api', 'Shoppers', 'Product page'],
      ['node', 'Price cache', '10s lifetime'],
      ['db', 'Product DB', 'Origin'],
    ],
    roles: [
      'All six shoppers request the same product before any fresh response arrives. A seventh shopper arrives after the cache has been filled.',
      'The cache serves a price until its expiry. Request coalescing lets callers share a pending lookup for the same key while the cache is empty.',
      'Every product lookup reads the current price and logs a row in Origin reads. Compare the number of rows with the number of shoppers.',
    ],
    edges: ['Check', 'Load'],
    guide: [
      [
        'Count the misses',
        'An expired entry is a miss even while its old value is still visible in Cache. Compare how many requests miss and how many times the database reads the product.',
      ],
      [
        'Share work safely',
        'Only combine requests that can share exactly the same response. Include the currency, region and any customer-specific pricing in the key. A failed lookup must release the shared promise so a later request can retry.',
      ],
      [
        'What runs here?',
        'A PostgreSQL table models a cache. A scripted clock makes six requests miss together. The Node server uses real concurrent queries or a shared promise for one product in one process. Origin reads is an audit log.',
      ],
    ],
  },
  isolation: {
    title: 'Isolation levels',
    icon: Layers,
    group: 'Concurrency',
    subtitle:
      'A pair sells while a stock report is running. Should its summary and detail page show the same count?',
    nodes: sessions,
    edges: ['Read', 'Update'],
    reverse: [1],
    guide: [
      [
        'Predict the second read',
        'Session A starts with ten units. B removes one and commits. Check Reads against Inventory before A commits. Reads records query results. Inventory shows committed state on a third connection.',
      ],
      [
        'Snapshot lifetime',
        'Read committed takes a fresh snapshot for each statement. Repeatable read keeps the first query’s snapshot through commit. Neither blocks the ordinary reader in this experiment.',
      ],
      [
        'Trade-off',
        'Stable snapshots make reports consistent but can retain old row versions during long transactions. Repeatable read alone does not rule out write skew across rows.',
      ],
    ],
  },
  optimistic: {
    title: 'Optimistic locking',
    icon: LockKeyhole,
    group: 'Concurrency',
    subtitle:
      'Maya and Leo buy one pair each. Can both checkouts succeed while stock falls by only one?',
    nodes: sessions,
    edges: ['Buy', 'Buy'],
    reverse: [1],
    guide: [
      [
        'Two stale calculations',
        'Both sessions subtract one from the original value of ten. Each computes nine. A blind write allows both to succeed while losing one decrement. Compare Reads to Inventory.',
      ],
      [
        'Compare and swap',
        'Put the previously read version in the UPDATE predicate. An empty RETURNING result signals a conflict. Re-read and recompute before retrying.',
      ],
      [
        'When to simplify',
        'For a counter, an atomic decrement with a sufficient-stock predicate is often enough. Version checks help when the calculation depends on more of the row.',
      ],
    ],
  },
  election: {
    title: 'Leader election',
    icon: Crown,
    group: 'Concurrency',
    subtitle:
      'Two schedulers want to send the nightly stock report. When is it safe for the second one to take over?',
    nodes: [
      ['api', 'Node A', 'Candidate'],
      ['db', 'PostgreSQL', 'Advisory lock'],
      ['node', 'Node B', 'Candidate'],
    ],
    edges: ['Acquire', 'Contend'],
    reverse: [1],
    guide: [
      [
        'One lock, two contenders',
        'Both nodes call a nonblocking function with the same key. The winner gets true. Watch Locks for actual pg_locks entries. Election is a history of committed bids. An uncommitted bid appears there only after commit.',
      ],
      [
        'Choose a lifetime',
        'Session locks survive commit and release on disconnect. Use a dedicated connection. A transaction lock expires at commit or rollback, which is useful for short critical sections.',
      ],
      [
        'Failure boundary',
        'The old leader may keep acting after losing connectivity. Protect external resources with a monotonically increasing fencing token that the resource checks.',
      ],
    ],
  },
}
export const roadmap = [
  [
    'Consistent hashing',
    'Add a fourth cache server. Compare how many product keys move under modulo routing and a hash ring, then count cold misses.',
  ],
  [
    'Change data capture',
    'Pause an inventory change stream, update stock, then resume from a saved offset. Watch a search index catch up and handle a replayed change.',
  ],
  [
    'Replication lag',
    'Send writes to a primary and reads to a delayed replica. Measure stale reads and test read-your-writes routing.',
  ],
  [
    'Circuit breakers',
    'Slow one downstream service, exhaust a connection pool and observe recovery through half-open probes.',
  ],
  [
    'Saga compensation',
    'Fail payment after inventory reservation and retry a compensating action that has already succeeded.',
  ],
]
