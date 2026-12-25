import React, { useState } from 'react'

const series = [
  ['depth', 'Queue depth', 'Ready + backoff', '#6545df'],
  ['throughput', 'Throughput', 'Jobs sent per second', '#087d68'],
  ['retries', 'Retries', 'Repeat claims', '#ac5b08'],
  ['latency', 'Avg latency', 'Checkout to sent', '#2764c1'],
]

function format(key, value) {
  if (value == null) return '—'
  if (key === 'latency') return value.toFixed(1) + 's'
  if (key === 'throughput') return value.toFixed(1) + '/s'
  return String(value)
}

function Trend({ metric, samples, point, inspect, markers }) {
  const [key, label, caption, color] = metric
  const peak = Math.max(1, ...samples.map((p) => p[key] ?? 0))
  const x = (i) => 3 + (194 * i) / Math.max(1, samples.length - 1)
  const y = (p) => 40 - (p[key] / peak) * 35
  const selected = samples.indexOf(point)
  // No completed job means unknown latency. Keep the gap rather than
  // suggesting that the checkout suddenly became instantaneous.
  const lines = []
  samples.forEach((sample, i) => {
    if (sample[key] == null) return
    const coord = x(i) + ',' + y(sample)
    if (samples[i - 1]?.[key] == null) lines.push('M' + coord)
    else lines[lines.length - 1] += ' L' + coord
  })
  return (
    <div className="trend" style={{ '--tone': color }}>
      <div>
        <strong>{label}</strong>
        <b>{format(key, point[key])}</b>
      </div>
      <svg
        viewBox="0 0 200 44"
        preserveAspectRatio="none"
        aria-hidden="true"
        onPointerMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect()
          inspect(Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)))
        }}
      >
        <defs>
          <linearGradient id={'fill-' + key} x2="0" y2="1">
            <stop stopColor={color} stopOpacity=".18" />
            <stop offset="1" stopColor={color} stopOpacity=".025" />
          </linearGradient>
        </defs>
        <path d="M0 40H200 M0 22H200 M0 4H200" stroke="#ebeef5" strokeWidth=".9" />
        {markers.map((i) => (
          <path key={i} d={`M${x(i)} 0V41`} stroke="#888da1" strokeDasharray="3 3" />
        ))}
        {key !== 'latency' && samples.length > 1 && (
          <path d={lines[0] + ' V40 H3 Z'} fill={'url(#fill-' + key + ')'} />
        )}
        {lines.map((d, i) => (
          <path
            key={i}
            d={d}
            fill="none"
            stroke={color}
            strokeWidth="2"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        ))}
        {key === 'latency' &&
          samples.map(
            (p, i) =>
              p[key] != null &&
              samples[i - 1]?.[key] == null && (
                <circle key={i} cx={x(i)} cy={y(p)} r="1.8" fill={color} />
              ),
          )}
        {point !== samples.at(-1) && (
          <path d={`M${x(selected)} 1V42`} stroke={color} strokeWidth="1" />
        )}
        {point[key] != null && <circle cx={x(selected)} cy={y(point)} r="2.8" fill={color} />}
      </svg>
      <small>
        {caption}
        {key !== 'depth' ? ' · 10s' : ''}
      </small>
    </div>
  )
}

export function QueueTrends({ samples }) {
  const [position, inspect] = useState(null)
  const last = samples.at(-1)
  const point = position == null ? last : samples[Math.round(position * (samples.length - 1))]
  const markers = samples
    .map((s, i) => (i > 0 && s.size !== samples[i - 1].size ? i : 0))
    .filter(Boolean)
  return (
    <section
      className="trends"
      aria-label="Live queue metrics"
      onPointerLeave={() => inspect(null)}
    >
      <div className="trend-grid">
        {series.map((metric) => (
          <Trend key={metric[0]} {...{ metric, samples, point, inspect, markers }} />
        ))}
      </div>
      <div className="trend-caption">
        <span>{last.second === 0 ? 'Live' : `Last ${last.second - samples[0].second}s`}</span>
        {markers.length > 0 && <span className="resize-key">Worker change</span>}
        {position != null ? (
          <span>
            {last.second - point.second}s ago · {point.size}{' '}
            {point.size === 1 ? 'worker' : 'workers'} · {point.rate} orders/s
          </span>
        ) : (
          <span className="hint">Hover to compare</span>
        )}
      </div>
    </section>
  )
}
