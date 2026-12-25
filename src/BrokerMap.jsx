import React from 'react'
import { Crown, Copy, RefreshCw, Server, Skull, CircleOff } from 'lucide-react'
import './brokers.css'

function copyState(partition, id, online) {
  if (!online) return ['offline', 'Offline', CircleOff]
  if (!partition.replicas.includes(id)) return ['missing', 'No copy', CircleOff]
  if (partition.leader === id) return ['leader', 'Leader', Crown]
  if (!partition.isr.includes(id)) return ['catchup', 'Syncing', RefreshCw]
  return ['follower', 'Follower', Copy]
}

function explanation(cluster) {
  const { partitions, held, ready, nodes, stale } = cluster
  if (stale)
    return [
      'Refreshing Kafka metadata',
      'The map shows the last known assignments. Kafka can briefly stop reporting leaders during an election.',
    ]
  if (held) {
    const pending = partitions.some((p) => p.leader === held || p.isr.includes(held))
    if (pending)
      return [
        'B' + held + ' is leaving the cluster',
        'Kafka still lists the old assignment while it detects the failure. Writes to affected partitions can pause until a remaining in-sync replica becomes leader.',
      ]
    return [
      'Two copies can still accept writes',
      'Each partition has two in-sync replicas. Send orders now, then restart B' +
        held +
        '. Kafka needs both live replicas to acknowledge the write.',
    ]
  }
  if (!ready)
    return [
      'Waiting for replicas to catch up',
      nodes.every(Boolean)
        ? 'A broker can be reachable while it is copying missed records. Watch each in-sync replica count return to 3/3.'
        : 'Kafka is starting or recovering. The surviving brokers can keep serving the topic while the missing broker rejoins.',
    ]
  if (cluster.lastChange)
    return [
      'All three copies are in sync',
      'The returning broker can rejoin as a follower. A recovered replica does not have to take back leadership. Check the history to see which partitions moved.',
    ]
  return [
    'Pick the leader of P0',
    'Click Kill on the broker with the crown in row P0. Watch which follower becomes leader and how the in-sync replica count changes. The brokers are shared by all open Kafka labs.',
  ]
}

export function BrokerMap({ data, command, busy }) {
  const { cluster, partitions: offsets } = data
  const [title, body] = explanation(cluster)
  return (
    <>
      <section className="broker-logs replica-map">
        <div className="broker-heading">
          <b>
            Topic <code>{data.topic}</code>
          </b>
          <span>3 copies · Minimum 2 in sync · All acknowledgments</span>
        </div>
        <div className="replica-grid">
          <div className="map-label">Partition</div>
          {cluster.nodes.map((online, index) => {
            const id = index + 1
            const stopped = cluster.held === id
            return (
              <div className="broker-node" key={id}>
                <b>
                  <Server /> Broker {id}
                </b>
                <span className={online ? 'up' : 'down'}>
                  {stopped ? (online ? 'Stopping' : 'Offline') : online ? 'Online' : 'Starting'}
                </span>
                <button
                  className={'btn ' + (stopped ? 'recover' : 'stop')}
                  disabled={busy || !cluster.controls || (stopped ? online : !cluster.ready)}
                  aria-label={(stopped ? 'Restart' : 'Kill') + ' broker ' + id}
                  onClick={() => command(stopped ? 'restartBroker' : 'killBroker', id)}
                >
                  {stopped ? <RefreshCw /> : <Skull />}
                  {stopped ? 'Restart' : 'Kill'}
                </button>
              </div>
            )
          })}
          <div className="map-label" title="In-sync replicas">
            ISR
          </div>
          {cluster.partitions.map((p) => (
            <React.Fragment key={p.id}>
              <div className="map-partition">
                <b>P{p.id}</b>
                <span>{offsets[p.id].end} orders</span>
              </div>
              {cluster.nodes.map((online, i) => {
                const [type, text, Icon] = copyState(p, i + 1, online)
                return (
                  <div
                    className={'map-copy ' + type}
                    key={i + '-' + type}
                    aria-label={'P' + p.id + ' on broker ' + (i + 1) + ' · ' + text}
                  >
                    <Icon />
                    {text}
                  </div>
                )
              })}
              <b className={'map-isr' + (p.isr.length < 3 ? ' reduced' : '')}>
                {p.isr.length}/{p.replicas.length}
              </b>
            </React.Fragment>
          ))}
        </div>
        <p className="replica-key">
          <b>ISR</b> counts replicas Kafka considers in sync, including the leader. A leader accepts
          writes and followers copy its log.
        </p>
        {cluster.lastChange && (
          <div className="last-assignment" key={cluster.lastChange}>
            <span>Last change</span>
            {cluster.lastChange}
          </div>
        )}
      </section>
      <div className="broker-lesson" aria-live="polite">
        <b>{title}</b>
        <p>{body}</p>
      </div>
    </>
  )
}
