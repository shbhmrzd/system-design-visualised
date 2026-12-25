import React from 'react'
import {
  ArrowRight,
  ChevronDown,
  ShoppingBag,
  CircleAlert,
  ShieldCheck,
  History,
} from 'lucide-react'

const warehouse = ['parcel', 'Warehouse', 'Reserves stock']
export function checkoutDiagram(lab, state) {
  const scenario = state?.scenario
  const [service, db, workers, broker] = lab.nodes
  if (scenario === 'direct') {
    const restarted = state.index === state.steps.length
    return {
      ...lab,
      nodes: [[db[0], db[1], 'Order record'], service, broker, warehouse],
      edges: [restarted ? 'Read' : 'Save', state.index === 1 ? 'Publish' : 'Missed', 'Deliver'],
      reverse: restarted ? [] : [0],
    }
  }
  if (
    scenario === 'recovery' ||
    scenario === 'duplicate' ||
    scenario === 'pool' ||
    scenario === 'live'
  ) {
    const recording = state.trace.some((t) => t.command === 'UPDATE') && state.active.includes(1)
    return {
      ...lab,
      nodes: [
        service,
        db,
        scenario === 'live' ? ['pool', 'Worker pool', 'Independent sessions'] : workers,
        broker,
        warehouse,
      ],
      edges: ['Write', recording ? 'Mark sent' : 'Claim', 'Publish', 'Deliver'],
      reverse: recording ? [1] : [],
    }
  }
  return lab
}

export function CheckoutStory({ scenario, choose, busy }) {
  return (
    <details className="case panel" open>
      <summary>
        <ShoppingBag />
        <span>Order #1042</span>Will Maya get her running shoes?
        <ChevronDown />
      </summary>
      <div className="reading">
        <p>
          Maya sees “Order confirmed.” The warehouse reserves her shoes only when it receives an{' '}
          <code>order.created</code> message. The order service sends that message through a broker,
          which holds it until the warehouse can read it. What if the service crashes just after
          saving the order?
        </p>
        <div className="contrast">
          <section>
            <h4>
              <CircleAlert />
              Without an outbox
            </h4>
            <p>
              Checkout saves the order, then tries to notify the warehouse. A crash between those
              calls leaves no record of the unsent message. Sending first risks reserving shoes for
              an order that never saves.
            </p>
            <button disabled={busy} onClick={() => choose('direct')}>
              {scenario === 'direct' ? 'Follow the failed checkout' : 'Trace without outbox'}{' '}
              <ArrowRight />
            </button>
          </section>
          <section>
            <h4>
              <ShieldCheck />
              With an outbox
            </h4>
            <p>
              Checkout saves the order and a job in one database transaction. The jobs table is the
              outbox. Both rows survive or neither does. A worker reads the job and sends the
              message even if checkout never restarts.
            </p>
            <button disabled={busy} onClick={() => choose('recovery')}>
              {scenario === 'recovery' ? 'Follow order #1042' : 'Trace with outbox'} <ArrowRight />
            </button>
          </section>
        </div>
      </div>
    </details>
  )
}

// Explain the purpose of each executed statement next to its result.
export function queryNote({ actor, sql, rows, rowCount, error }) {
  if (error)
    return 'Worker 2 timed out waiting for job 1. The next step skips locked rows so other orders can move ahead.'
  if (sql.startsWith('BEGIN'))
    return actor === 'Order service'
      ? 'Start one transaction. Other sessions cannot see these writes until commit.'
      : 'Keep this connection open so its lock lasts through publication.'
  if (sql.startsWith('COMMIT'))
    return actor === 'Order service'
      ? 'Make all of checkout’s writes visible at once. A crash after this point cannot undo them.'
      : 'Make the worker’s update visible and release its lock.'
  if (sql.startsWith('ROLLBACK'))
    return 'Discard uncommitted changes and release any locks held by this transaction.'
  if (sql.startsWith('WITH saved'))
    return 'Use the order IDs returned by the first insert to write the corresponding jobs in the same transaction.'
  if (sql.startsWith('INSERT INTO orders'))
    return 'Store the purchase. The row returned below still belongs to the open transaction.'
  if (sql.startsWith('INSERT INTO jobs'))
    return 'Record the obligation to send order.created. The order ID identifies the purchase and the job ID identifies this particular event.'
  if (sql.includes('pg_terminate_backend'))
    return 'The supervisor ends the database session to reproduce a process crash. PostgreSQL rolls back any open transaction and releases its locks.'
  if (sql.includes('SKIP LOCKED'))
    return rowCount
      ? `Pick the earliest eligible row and lock it. If a worker holds that row, skip it and keep looking. This call claimed job ${rows[0].id} for order #${rows[0].order_id}.`
      : 'Nothing is ready at this lab time. The query excludes future retries, completed jobs, parked failures and rows held by other workers.'
  if (sql.startsWith('INSERT INTO messages'))
    return 'The broker commits on a separate connection. This message survives even if the worker crashes before updating the job.'
  if (sql.startsWith('UPDATE jobs'))
    return sql.includes('last_error = NULL')
      ? 'Only mark a job sent after the broker confirms receipt. A failure before commit leaves it eligible for another attempt.'
      : 'Count the failed attempt. Each left shift doubles the delay in seconds. On the third failure the job leaves the retry queue.'
  if (sql.startsWith('SELECT job_id'))
    return rowCount
      ? `The warehouse reads only order.created messages. It received ${rowCount} ${rowCount === 1 ? 'delivery' : 'deliveries'} for ${new Set(rows.map((r) => r.job_id)).size} distinct job IDs.`
      : 'The broker has no order.created message. The warehouse has nothing to reserve.'
  if (sql.startsWith('INSERT INTO reservations'))
    return rowCount
      ? 'This job ID is new. Insert one reservation and keep the ID as a receipt.'
      : 'The unique job ID already exists. The warehouse ignores this duplicate and reserves no extra stock.'
  if (actor === 'Replacement service')
    return 'The restarted service can recover the order, but the row says nothing about delivery.'
}

const roles = {
  api: 'Checkout accepts Maya’s order. It can confirm the purchase as soon as the order and the job commit. It does not need a live connection to the warehouse.',
  db: 'PostgreSQL stores the purchase in orders and the intent to publish in jobs. The two rows share order ID 1042. A rollback removes both, so an aborted purchase cannot trigger a reservation.',
  pool: 'Each worker uses its own database session. FOR UPDATE locks a job until the transaction ends. SKIP LOCKED lets another worker move straight to a different ready job. An interrupted transaction releases its lock.',
  mail: 'The broker is a durable inbox for consumers. A separate PostgreSQL session models it here. Once it accepts a message, rolling back the worker transaction cannot take the message back.',
  parcel:
    'The warehouse listens for order.created. It uses the job ID as a unique key when inserting a reservation. If the broker delivers the event twice, the second insert changes no rows.',
}
export function componentRole(type, scenario) {
  if (scenario === 'direct') {
    if (type === 'api')
      return 'Checkout saves Maya’s order and plans to send a separate notification. That plan lives only in the service’s memory. A crash erases it.'
    if (type === 'db')
      return 'PostgreSQL records the purchase. In this version checkout writes no job, so the database has no record of whether the notification still needs sending.'
    if (type === 'parcel')
      return 'The warehouse reserves stock when it receives order.created. It does not scan the checkout database. With no message, it has no reason to reserve a pair.'
  }
  return roles[type]
}

export function Trace({ history, state, review, busy, open }) {
  return (
    <div className="trace">
      {history.map((h) => {
        const { Orders, Jobs, Messages, Reservations } = h.tables
        const job = Jobs.find((j) => j.order_id === 1042)
        const messages = Messages.filter((m) => m.order_id === 1042).length
        const order = Orders.find((o) => o.id === 1042)
        const reservation = Reservations?.find((r) => r.order_id === 1042)
        return (
          <div key={h.index} className={h.index === state.index ? 'viewing' : ''}>
            <button
              className="snapshot"
              disabled={busy}
              onClick={() => review(h.index)}
              aria-label={'Review step ' + h.index}
            >
              <b>{h.index}</b>
              <span>
                <strong>{h.steps[h.index - 1]}</strong>
                <small>
                  {order ? 'Order #1042 saved' : 'No saved order'} ·{' '}
                  {job
                    ? `Job ${job.id} ${job.status}${job.worker ? ' by ' + job.worker : ''}`
                    : 'No job'}{' '}
                  · {messages} {messages === 1 ? 'message' : 'messages'}
                  {Reservations && (reservation ? ' · 1 pair reserved' : ' · No reservation')}
                </small>
              </span>
            </button>
            <button className="inspect-trace" onClick={() => open('sql', h.index - 1)}>
              {h.trace.length} {h.trace.length === 1 ? 'query' : 'queries'}
              <ArrowRight />
            </button>
          </div>
        )
      })}
      <p>
        <History />
        Choose a step to review its recorded rows and explanation. The database stays at the latest
        step.
      </p>
    </div>
  )
}
