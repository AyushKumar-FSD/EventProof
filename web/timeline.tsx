import { Diagnosis } from './findings.js'
import { Flow } from './guide.js'
import { useState } from 'react'
import {
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  CircleDashed,
  Code2,
  RotateCcw,
  ShieldX,
  XCircle,
} from 'lucide-react'
import { ok, rejected, scenarios, targets, negative } from '../shared/model.js'
import type { Attempt, Audit, Log, Outcome, Summary, Transaction } from '../shared/model.js'
import {
  api,
  Badge,
  clock,
  CopyId,
  Empty,
  ms,
  num,
  Records,
  runId,
  ScenarioName,
  stamp,
  useData,
} from './ui.js'

export function Transactions({ run, version, filter }: { run?: number; version: number; filter?: string }) {
  return (
    <Records<Transaction>
      title="Transactions"
      table="tx"
      run={run}
      version={version}
      filter={filter}
      placeholder="Search ID, scenario or status"
      render={(rows) => (
        <table>
          <thead>
            <tr>
              <th>Transaction ID</th>
              <th>Scenario</th>
              <th>Amount</th>
              <th>Payment status</th>
              <th>Test result</th>
              <th>Issues</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((t) => (
              <tr key={t.id} className="click" onClick={() => (location.hash = 'transaction/' + t.id)}>
                <td className="mono">
                  <a href={'#transaction/' + t.id}>{t.id}</a>
                </td>
                <td>
                  <ScenarioName name={t.scenario} />
                </td>
                <td>₹{num(t.events[0].payload.data.amount / 100)}</td>
                <td>{t.actual && t.actual.state !== 'none' ? <Badge value={t.actual.state} /> : '—'}</td>
                <td>
                  <Badge value={t.verdict} />
                </td>
                <td className={t.issues.length ? 'issue' : ''}>{t.issues.length}</td>
                <td>
                  <ChevronRight size={16} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    />
  )
}
const code = (a: Attempt) => (a.code ? 'HTTP ' + a.code : a.error)
export function Logs({ dead, version }: { dead: boolean; version: number }) {
  return (
    <Records<Log>
      title={dead ? 'Failed events' : 'Delivery attempts'}
      table={dead ? 'dead' : 'log'}
      version={version}
      placeholder="Search ID, type or code"
      render={(rows) => (
        <table>
          <thead>
            <tr>
              <th>Event ID</th>
              <th>Event type</th>
              <th>Attempt</th>
              <th>Response</th>
              <th>Time</th>
              <th>Timestamp</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map(({ txId, type, attempt: a, eventId }, i) => (
              <tr key={i} className="click" onClick={() => (location.hash = 'transaction/' + txId)}>
                <td className="mono">
                  <a href={'#transaction/' + txId}>{eventId}</a>
                </td>
                <td>{type}</td>
                <td>{a.kind}</td>
                <td className={ok(a) ? 'success' : 'issue'}>{code(a)}</td>
                <td>{a.kind === 'withheld' ? '—' : ms(a.ms)}</td>
                <td title={stamp(a.at)}>{clock(a.at)}</td>
                <td>
                  {dead ? (
                    <span className="text-link">
                      Review <ArrowRight size={14} />
                    </span>
                  ) : (
                    <ChevronRight size={16} />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    />
  )
}
export function AuditLog({ version }: { version: number }) {
  return (
    <Records<Audit>
      title="Runner activity"
      table="audit"
      version={version}
      placeholder="Search activity"
      render={(rows) => (
        <table>
          <thead>
            <tr>
              <th>Time</th>
              <th>Action</th>
              <th>Simulation</th>
              <th>Details</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((a) => (
              <tr key={a.id}>
                <td>{stamp(a.at)}</td>
                <td>{a.action}</td>
                <td>
                  <a className="text-link" href={'#run/' + a.runId}>
                    {runId(a.runId)}
                  </a>
                </td>
                <td>{a.detail}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    />
  )
}

function outcome(o: Outcome) {
  return (
    (o.state === 'none' ? 'No payment' : o.state) +
    ' · ' +
    o.orders +
    (o.orders === 1 ? ' order' : ' orders') +
    ' · ' +
    o.refunds +
    (o.refunds === 1 ? ' refund' : ' refunds') +
    (o.refundedAmount !== undefined ? ' · ₹' + num(o.refundedAmount / 100) + ' refunded' : '')
  )
}
export function Timeline({
  id,
  version,
  summary,
  refresh,
}: {
  id: string
  version: number
  summary: Summary
  refresh: () => void
}) {
  const { value: tx, error } = useData<Transaction & { original?: Transaction }>(
    'tx?id=' + encodeURIComponent(id),
    version,
  )
  const [sending, set] = useState('')
  const [message, notify] = useState('')
  const [failure, fail] = useState('')
  if (!tx) return <Empty error={error} loading={!error} />
  const run = summary.runs.find((r) => r.id === tx.runId)
  const custom = run?.config.target === 'custom'
  const invalid = tx.scenario === 'invalid'
  const replay = async (eventId: string) => {
    if (custom && !confirm('Confirm authorization to replay this test event to ' + run.endpoint + '?')) return
    set(eventId)
    notify('')
    fail('')
    try {
      const updated = await api<Transaction>('replay', { eventId, txId: id, authorized: custom })
      const last = updated.events.find((e) => e.payload.id === eventId)!.attempts.at(-1)!
      notify('Replay completed · ' + code(last))
      refresh()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      set('')
    }
  }
  return (
    <>
      <section className="card report">
        <div className="section-head">
          <h2>
            <ScenarioName name={tx.scenario} />
            <Badge value={tx.verdict} />
          </h2>
          <a className="text-link" href={'#run/' + tx.runId}>
            {runId(tx.runId)} <ArrowRight size={15} />
          </a>
        </div>
        <div className="report-body">
          <div className="metadata">
            <CopyId value={tx.id} />
            <span>₹{num(tx.events[0].payload.data.amount / 100)}</span>
            {run && <span>{targets[run.config.target]}</span>}
          </div>
          <dl>
            {tx.original &&
              [tx.original, tx].map((item, i) => (
                <div key={i}>
                  <dt>{i ? 'After replay' : 'Original execution'}</dt>
                  <dd>
                    <Badge value={item.verdict} />{' '}
                    {item.events.some((e) => e.dead) ? 'Awaiting delivery' : 'Delivery complete'} ·{' '}
                    {item.actual ? outcome(item.actual) : 'No state receipt'}
                  </dd>
                </div>
              ))}
            {[
              ['Expected', outcome(tx.expected) + (invalid ? ' · reject signature' : '')],
              [
                'Actual',
                tx.actual
                  ? outcome(tx.actual)
                  : tx.verdict === 'Running'
                    ? 'In progress'
                    : invalid && tx.verdict === 'Passed'
                      ? 'Signature rejected'
                      : 'No state receipt',
              ],
              [
                'Detected issue',
                tx.issues.join(' · ') ||
                  (tx.verdict === 'Unverified'
                    ? (tx.inconclusive ?? 'Insufficient evidence')
                    : tx.verdict === 'Running'
                      ? 'Evaluating…'
                      : 'None detected'),
              ],
              ['Evidence source', tx.verification ?? 'Historical receipt'],
              ['Recommendation', scenarios[tx.scenario][2]],
            ].map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd className={k === 'Detected issue' && tx.issues.length ? 'issue' : ''}>{v}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>
      <Flow tx={tx} />
      <Diagnosis tx={tx} />
      <section className="card timeline">
        <div className="section-head">
          <h2>Event timeline</h2>
          <small>Local time</small>
        </div>
        {message && (
          <div className="note" role="status">
            {message}
          </div>
        )}
        {failure && (
          <div className="warning" role="alert">
            {failure}
          </div>
        )}
        {tx.events.map((e) => (
          <article key={e.payload.id}>
            <div className="event-head">
              <div>
                <h3>
                  {e.payload.type} <small>v{e.payload.data.version}</small>
                </h3>
                <CopyId value={e.payload.id} />
              </div>
              <button
                className="btn"
                disabled={!e.done || !!sending || summary.busy}
                onClick={() => replay(e.payload.id)}
              >
                <RotateCcw size={14} />
                {sending === e.payload.id ? 'Replaying…' : e.dead ? 'Recover event' : 'Replay event'}
              </button>
            </div>
            {e.dead && <p className="warning">In dead letter queue</p>}
            {e.probe && <p>Signature test · {e.probe}</p>}
            {invalid && e.probe !== 'control' && (
              <p className="issue">
                <ShieldX size={15} /> Invalid signature injected
              </p>
            )}
            {!e.attempts.length && (
              <p>
                <CircleDashed size={15} /> Awaiting delivery
              </p>
            )}
            {e.attempts.map((a, i) => (
              <details key={i} className="attempt">
                <summary>
                  <span className={ok(a) || (negative(a.probe) && rejected(a)) ? 'success' : 'issue'}>
                    {ok(a) || (negative(a.probe) && rejected(a)) ? <CheckCircle2 /> : <XCircle />}
                  </span>
                  <span>{clock(a.at)}</span>
                  <strong>{a.kind}</strong>
                  <span>{code(a)}</span>
                  <span>{a.kind === 'withheld' ? '—' : ms(a.ms)}</span>
                  <ChevronRight size={15} />
                </summary>
                <pre>{JSON.stringify(a, null, 2)}</pre>
              </details>
            ))}
            <details>
              <summary className="text-link">
                <Code2 size={15} />
                Inspect payload
              </summary>
              <pre>{JSON.stringify(e.payload, null, 2)}</pre>
            </details>
          </article>
        ))}
      </section>
    </>
  )
}
