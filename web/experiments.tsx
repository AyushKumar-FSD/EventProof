import { demo } from './platform.js'
import { useState } from 'react'
import type { Config } from '../shared/model.js'
import { num, useData, Empty } from './ui.js'
import { Select } from './dashboard.js'

type Range = { median: number; min: number; max: number }
type Group = {
  config: Config
  rps: Range
  p95: Range
  p50: Range
  p99: Range
  consistency: Range
  recovery: Range
  average: Range
  receiver: Range | null
}
const views = {
  'Throughput by concurrency': ['concurrency', 'rps', ' req/s'],
  'P95 by concurrency': ['concurrency', 'p95', ' ms'],
  'Consistency by injection': ['injection', 'consistency', '%'],
  'Recovery by retry budget': ['retries', 'recovery', '%'],
  'Throughput by payment count': ['count', 'rps', ' req/s'],
} as const
export function Experiments() {
  const [view, set] = useState<keyof typeof views>('Throughput by concurrency')
  const { value, error } = useData<{ groups: Group[]; trials: number; node: string; os: string }>(
    'benchmarks',
    0,
  )
  if (!value?.groups)
    return (
      <section className="card">
        <Empty error={error} loading={!error && !value}>
          Run npm run benchmark to collect trials.
        </Empty>
      </section>
    )
  const [axis, metric, unit] = views[view]
  const rows = value.groups
    .filter(({ config: c }) =>
      axis === 'retries'
        ? c.scenario === 'retry'
        : axis === 'concurrency'
          ? c.scenario === 'succeeded'
          : c.scenario === 'concurrent' &&
            c.concurrency === 4 &&
            (axis === 'injection' || c.injection === 100) &&
            (axis === 'count' || c.count === 100),
    )
    .sort((a, b) => a.config[axis] - b.config[axis])
  const max = unit === '%' ? 100 : Math.max(1, ...rows.map((r) => r[metric]?.median ?? 0))
  const labels = [...new Set(rows.map((r) => r.config[axis]))]
  return (
    <section className="card experiments">
      <div className="section-head">
        <h2>Load experiments</h2>
        <Select
          label="Benchmark chart"
          options={Object.keys(views)}
          value={view}
          onChange={(v) => set(v as keyof typeof views)}
        />
      </div>
      <div className="legend">
        <span>
          <i style={{ background: '#ff622d' }} />
          Faulty
        </span>
        <span>
          <i style={{ background: '#0cb483' }} />
          Corrected
        </span>
        <small>
          Median of {value.trials} trials · {value.os} · Node {value.node}
        </small>
      </div>
      {labels.map((x) => (
        <div className="bar-group" key={x}>
          <b>
            {x}
            {axis === 'injection' ? '%' : ''}
          </b>
          <div>
            {rows
              .filter((r) => r.config[axis] === x)
              .map((r) => (
                <div
                  className="bar"
                  key={r.config.target}
                  title={r.config.target + ' · range ' + r[metric].min + '–' + r[metric].max + unit}
                >
                  <span
                    style={{
                      background: r.config.target === 'fixed' ? '#0cb483' : '#ff622d',
                      width: (r[metric].median / max) * 100 + '%',
                    }}
                  />
                  <small>
                    {num(r[metric].median)}
                    {unit}
                  </small>
                </div>
              ))}
          </div>
        </div>
      ))}
      <details>
        <summary>Trial ranges and latency percentiles</summary>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>{axis}</th>
                <th>Receiver</th>
                <th>Min – max</th>
                <th>Mean</th>
                <th>P50</th>
                <th>P95</th>
                <th>P99</th>
                <th>Handler mean</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.config.target + r.config[axis]}>
                  <td>{r.config[axis]}</td>
                  <td>{r.config.target}</td>
                  <td>
                    {r[metric].min} – {r[metric].max}
                    {unit}
                  </td>
                  {[r.average, r.p50, r.p95, r.p99, r.receiver].map((v, i) => (
                    <td key={i}>{v ? v.median + ' ms' : '—'}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      <p className="note">
        {demo ? 'Recorded Node.js HTTP benchmarks' : 'Local benchmark suite'} ·{' '}
        {axis === 'retries'
          ? 'One HTTP 503 per payment.'
          : axis === 'concurrency'
            ? 'One success request per payment.'
            : 'Four concurrent copies per injected payment.'}{' '}
        <a
          className="text-link"
          href={demo ? './benchmark-results.json' : '/api/benchmarks'}
          download="benchmark-results.json"
        >
          Download trials
        </a>
      </p>
    </section>
  )
}
