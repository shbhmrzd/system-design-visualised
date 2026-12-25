import { Send, Fingerprint, Layers, LockKeyhole, Crown } from 'lucide-react'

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
        'The dual-write problem',
        'If a service commits an order and then publishes an event, a crash between those calls can lose the event. Publishing first risks announcing an order that never commits. The outbox stores both records in one database transaction.',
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
    subtitle: 'Deliver a credit twice and see how a unique receipt protects the account balance.',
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
  isolation: {
    title: 'Isolation levels',
    icon: Layers,
    group: 'Concurrency',
    subtitle: 'Compare what two sessions see when a purchase commits between reads.',
    nodes: sessions,
    edges: ['Read', 'Update'],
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
    subtitle: 'Race two inventory updates and catch a lost sale with a version check.',
    nodes: sessions,
    edges: ['Buy', 'Buy'],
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
    subtitle: 'Use PostgreSQL advisory locks to elect one leader and observe failover.',
    nodes: [
      ['api', 'Node A', 'Candidate'],
      ['db', 'PostgreSQL', 'Advisory lock'],
      ['node', 'Node B', 'Candidate'],
    ],
    edges: ['Acquire', 'Contend'],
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
    'Cache stampede',
    'Expire a hot Redis key, then compare database load with request coalescing and randomized expiry.',
  ],
  [
    'Rate limiting',
    'Replay the same burst through a token bucket and a fixed window. Compare rejected requests at a window boundary.',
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
