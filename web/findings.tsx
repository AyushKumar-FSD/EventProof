import { useState } from 'react'
import { ArrowRight, TriangleAlert } from 'lucide-react'
import { diagnose, type Group } from '../shared/findings.js'
import { scenarios, targets, type Transaction } from '../shared/model.js'
import { Empty, runId, stamp, useData, Pages } from './ui.js'

export function Diagnosis({ tx }: { tx: Transaction }) {
  const items = diagnose(tx)
  if (!items.length) return null
  return (
    <section className="card prose">
      <h2>Diagnosis</h2>
      {items.map((d, i) => (
        <article className="diagnosis" key={i}>
          <h3>
            <TriangleAlert size={16} /> {d.title} · {d.severity}
          </h3>
          <p>
            <b>Evidence</b> · {d.evidence}
          </p>
          <p>
            <b>Likely cause</b> · {d.cause}
          </p>
          <p>
            <b>Correction</b> · {d.fix}
          </p>
          <p>
            <b>Verify</b> · Rerun {scenarios[tx.scenario][0]} from{' '}
            <a href={'#run/' + tx.runId}>the run report</a> after the fix.
          </p>
        </article>
      ))}
    </section>
  )
}

export function Findings({ version }: { version: number }) {
  return <FindingList {...useData<Group[]>('findings', version)} />
}
export function FindingList({
  value,
  error,
  compact,
}: {
  value?: Group[]
  error?: string
  compact?: boolean
}) {
  const [filters, set] = useState({ target: '', scenario: '', severity: '', date: '' })
  const [offset, page] = useState(0)
  const rows =
    value?.filter(
      (g) =>
        (!filters.target || g.target === filters.target) &&
        (!filters.scenario || g.scenario === filters.scenario) &&
        (!filters.severity || g.severity === filters.severity) &&
        (!filters.date ||
          new Date(g.started).toDateString() === new Date(filters.date + 'T00:00').toDateString()),
    ) ?? []
  const dropdown = (
    field: 'target' | 'severity' | 'scenario',
    name: string,
    options: Record<string, string>,
  ) => (
    <select
      aria-label={name}
      value={filters[field]}
      onChange={(e) => {
        page(0)
        set({ ...filters, [field]: e.target.value })
      }}
    >
      <option value="">All {name}</option>
      {Object.entries(options).map(([id, label]) => (
        <option key={id} value={id}>
          {label}
        </option>
      ))}
    </select>
  )
  return (
    <section className="card records">
      <div className="section-head">
        <h2>Reliability findings</h2>
        {compact ? (
          <a href="#findings" className="text-link">
            View all <ArrowRight size={15} />
          </a>
        ) : (
          <small>Latest evidence · grouped by run</small>
        )}
      </div>
      {!compact && (
        <div className="actions filters">
          {dropdown('severity', 'severities', { Critical: 'Critical', High: 'High', Medium: 'Medium' })}
          {dropdown('target', 'endpoints', targets)}
          {dropdown(
            'scenario',
            'scenarios',
            Object.fromEntries(Object.entries(scenarios).map(([k, v]) => [k, v[0]])),
          )}
          <input
            type="date"
            aria-label="Execution date"
            value={filters.date}
            onChange={(e) => {
              page(0)
              set({ ...filters, date: e.target.value })
            }}
          />
        </div>
      )}
      {!rows.length ? (
        <Empty loading={!value && !error} error={error}>
          No current findings for this selection.
        </Empty>
      ) : (
        <>
          {rows.slice(offset, offset + (compact ? 3 : 20)).map((g, i) => (
            <article key={i} className="finding">
              <span
                className={
                  'badge ' + (g.severity === 'Critical' ? 'red' : g.severity === 'High' ? 'amber' : 'blue')
                }
              >
                {g.severity}
              </span>
              <div>
                <b>
                  {g.title} × {g.count}
                </b>
                <p>
                  {scenarios[g.scenario][0]} · {targets[g.target]} · {runId(g.runId)} · {stamp(g.started)}
                </p>
                {!compact && <p>{g.fix}</p>}
              </div>
              <a className="text-link" href={'#transaction/' + g.txId}>
                Investigate <ArrowRight size={14} />
              </a>
            </article>
          ))}
          {!compact && <Pages total={rows.length} offset={offset} onPage={page} />}
        </>
      )}
    </section>
  )
}
export const descriptions: Record<string, string> = {
  'Total transactions': 'Completed payment tests. Each may trigger multiple deliveries.',
  'Delivery success': 'Share of attempted webhooks with a 2xx response. Includes rejection tests.',
  'Avg. response time': 'Average time until a full HTTP response, excluding timeouts and resets.',
  'Critical issues':
    'Current critical findings in this selection. Includes duplicate orders and excessive refunds.',
  Consistency: 'Share of verified payments matching expected state, orders and refunds.',
  'Issues detected': 'Original business and delivery failures before manual recovery.',
  'Transaction consistency': 'Share of verified payments matching expected state and operations.',
  'Failed event recovery': 'Events that succeeded after a failure, divided by failed events.',
  'Duplicate precision': 'Of reported repeats, the share that were true repeats.',
  'Duplicate recall': 'Of observed repeats, the share the receiver detected.',
  'P95 response time': '95% of timed responses finished within this duration.',
  'P50 response time': 'Median measured HTTP response time.',
  'P99 response time': '99% of timed responses finished within this duration.',
  'Peak in flight': 'Most simultaneous HTTP deliveries during this run.',
  'Requests per second': 'Original requests divided by elapsed run time including waits.',
  'Receiver processing': 'Mean measured time in the local handler, excluding transport.',
  'Unique events': 'Distinct notification IDs in the payment plans.',
  'Webhook attempts': 'Total HTTP sends, including retries and duplicate copies.',
  Transactions: 'Completed transaction tests.',
}
