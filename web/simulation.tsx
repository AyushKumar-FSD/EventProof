import { demo, downloadReport } from './platform.js'
import { descriptions } from './findings.js'
import { CompareButton } from './guide.js'
import { useState } from 'react'
import { ArrowRight, Download, Info, Play, RotateCcw, ShieldCheck, TriangleAlert } from 'lucide-react'
import type { Config, Run, Scenario, Summary } from '../shared/model.js'
import { baseline, defaults, localOnly, scenarios, targets } from '../shared/model.js'
import { api, Badge, Dialog, duration, Empty, ms, num, pct, runId, ScenarioName, stamp } from './ui.js'
import { Transactions } from './timeline.js'

export function Simulation({
  close,
  summary,
  initial,
}: {
  close: () => void
  summary: Summary
  initial?: Config
}) {
  const [c, set] = useState<Config>({ ...defaults, ...initial })
  const [error, fail] = useState('')
  const [authorized, allow] = useState(false)
  const [sending, submit] = useState(false)
  const custom = c.target === 'custom'
  const guest = !!summary.expires
  function field(name: keyof Config, label: string, min = 1, max = 250) {
    return (
      <label>
        {label}
        <input
          type="number"
          min={min}
          max={max}
          value={Number.isNaN(c[name]) ? '' : c[name]}
          required
          onChange={(e) => set({ ...c, [name]: e.target.valueAsNumber })}
        />
      </label>
    )
  }
  return (
    <Dialog title="New simulation" close={close}>
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          submit(true)
          try {
            const run = await api<Run>('runs', { ...c, authorized })
            location.hash = 'run/' + run.id
            close()
          } catch (e) {
            fail((e as Error).message)
            submit(false)
          }
        }}
      >
        <div className="fields">
          <label className="span">
            Scenario
            <select
              value={c.scenario}
              onChange={(e) => set({ ...c, scenario: e.target.value as Scenario, injection: 100 })}
            >
              {Object.entries(scenarios).map(([id, [name]]) => (
                <option key={id} value={id} disabled={custom && localOnly(id as Scenario)}>
                  {name}
                </option>
              ))}
            </select>
            <small>{scenarios[c.scenario][1]}</small>
          </label>
          <label className="span">
            Endpoint
            <select
              value={c.target}
              onChange={(e) =>
                set({
                  ...c,
                  target: e.target.value as Config['target'],
                  copies: e.target.value === 'custom' ? Math.min(c.copies, 4) : c.copies,
                  ...(guest && e.target.value === 'custom'
                    ? { count: 1, concurrency: 1, retries: Math.min(c.retries, 2) }
                    : {}),
                })
              }
            >
              {Object.entries(targets).map(([id, name]) => (
                <option
                  key={id}
                  value={id}
                  disabled={id === 'custom' && (!summary.endpoint || localOnly(c.scenario))}
                >
                  {name}
                </option>
              ))}
            </select>
            <small>
              {custom
                ? summary.endpoint
                : c.target === 'faulty'
                  ? 'Demo receiver with intentional processing errors.'
                  : 'Demo receiver with signature checks and atomic event claims.'}
            </small>
          </label>
          {field('amount', 'Amount per payment (₹)', 1, 1000000)}
          {guest && (
            <small className="span">
              {custom
                ? 'Verified sandbox · one payment per run.'
                : 'Guest limits · 20 payments, 4 parallel transactions and 4 copies.'}
            </small>
          )}
          {field('count', 'Transactions', 1, guest ? (custom ? 1 : 20) : custom ? 10 : 250)}
          {field('concurrency', 'Parallel transactions', 1, guest ? (custom ? 1 : 4) : custom ? 2 : 16)}
          {field('retries', 'Automatic retries', 0, guest && custom ? 2 : 3)}
          {c.retries > 0 && (
            <>
              <label>
                Retry policy
                <select
                  value={c.policy}
                  onChange={(e) => set({ ...c, policy: e.target.value as Config['policy'] })}
                >
                  <option value="exponential">Exponential</option>
                  <option value="fixed">Fixed</option>
                </select>
              </label>
              {field('backoff', 'Base wait (ms)', 10, guest ? 500 : 2000)}
            </>
          )}
          {(c.scenario === 'stuck' || c.scenario === 'delayed') &&
            field('delay', 'Delay (ms)', 10, guest ? 1500 : 5000)}
          {c.scenario === 'concurrent' && field('copies', 'Concurrent copies', 2, custom || guest ? 4 : 8)}
          {!baseline(c.scenario) && (c.count > 1 || c.injection !== 100) && (
            <label className="span">
              Failure injection{' '}
              <b>
                {Math.round((c.injection * c.count) / 100)} of {c.count} payments · {c.injection}%
              </b>
              <input
                type="range"
                min="0"
                max="100"
                value={c.injection}
                onChange={(e) => set({ ...c, injection: +e.target.value })}
              />
              <small>Remaining payments receive a normal success event.</small>
            </label>
          )}
          {custom && (
            <label className="check span">
              <input
                type="checkbox"
                required
                checked={authorized}
                onChange={(e) => allow(e.target.checked)}
              />
              I am authorized to test this sandbox endpoint.
            </label>
          )}
          {error && (
            <div className="warning span" role="alert">
              {error}
            </div>
          )}
        </div>
        <div className="foot">
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={summary.busy || sending}>
            <Play size={15} />
            {summary.busy ? 'Runner busy' : sending ? 'Starting…' : 'Run simulation'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

function measures(r: Run) {
  const s = r.stats
  return {
    Transactions: num(s.completed),
    'Unique events': num(s.events),
    'Webhook attempts': num(s.attempts),
    'Delivery success': pct(s.delivered, s.attempts),
    'Transaction consistency': pct(s.consistent, s.verified),
    'Failed event recovery': pct(s.recovered, s.failedEvents),
    'Duplicate precision': pct(s.tp, s.tp + s.fp),
    'Duplicate recall': pct(s.tp, s.tp + s.fn),
    'Avg. response time': ms(s.responses ? s.latency / s.responses : null),
    'P50 response time': ms(s.p50),
    'P99 response time': ms(s.p99),
    'Receiver processing': ms(s.receiverAvg),
    'P95 response time': ms(s.p95),
    'Requests per second': num(s.rps),
    'Peak in flight': num(s.peak),
    'Issues detected': num(s.issues),
  }
}
export function Benchmarks({ runs }: { runs: Run[] }) {
  const completed = runs.filter((r) => r.ended && r.verdict !== 'Interrupted')
  const [before, pickBefore] = useState(0)
  const [after, pickAfter] = useState(0)
  if (!completed.length)
    return (
      <section className="card">
        <Empty>Finish a simulation to benchmark it.</Empty>
      </section>
    )
  const matches = (a: Run, b: Run) =>
    Object.keys(a.config).every(
      (k) => k === 'target' || a.config[k as keyof Config] === b.config[k as keyof Config],
    )
  const latest = completed[0]
  const first =
    completed.find((r) => r.id === before) ??
    completed.find((r) => r.config.target === 'faulty' && matches(r, latest)) ??
    latest
  const second =
    completed.find((r) => r.id === after && r !== first) ??
    completed.find((r) => matches(r, first) && r.config.target !== first.config.target) ??
    completed.find((r) => r !== first)
  const choose = (value: Run, change: (id: number) => void, label: string) => (
    <label>
      {label}
      <select value={value.id} onChange={(e) => change(+e.target.value)}>
        {completed.map((r) => (
          <option key={r.id} value={r.id} disabled={label === 'Comparison' && r === first}>
            {runId(r.id)} · {scenarios[r.config.scenario][0]} · {targets[r.config.target]}
          </option>
        ))}
      </select>
    </label>
  )
  const comparison = second && measures(second)
  return (
    <section className="card comparison">
      <div className="fields">
        {choose(first, pickBefore, 'Baseline')}
        {second && choose(second, pickAfter, 'Comparison')}
        {(!second || !matches(first, second)) && (
          <div className="note span">
            <Info />
            {second
              ? 'Workloads differ. For a controlled comparison, rerun the same settings on another receiver.'
              : 'Run another simulation to compare results.'}
          </div>
        )}
      </div>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>Metric</th>
              <th>{runId(first.id)}</th>
              {second && <th>{runId(second.id)}</th>}
            </tr>
          </thead>
          <tbody>
            {Object.entries(measures(first)).map(([key, val]) => (
              <tr key={key}>
                <td title={descriptions[key]}>{key}</td>
                <td>{val}</td>
                {comparison && <td>{comparison[key as keyof typeof comparison]}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="note">
        <Info />A dash means no eligible evidence. Peak in flight is the highest observed concurrency in that
        run. <a href="#docs">Metric definitions</a>
      </p>
    </section>
  )
}

export function Report({ run, version, start }: { run: Run; version: number; start: (c: Config) => void }) {
  const c = run.config,
    s = run.stats,
    bad = run.verdict === 'Failed' || run.verdict === 'Interrupted'
  return (
    <>
      <section className="card report">
        <div className="section-head">
          <h2>
            <ScenarioName name={c.scenario} />
            <Badge value={run.verdict} />
          </h2>
          <div className="actions">
            {c.target !== 'custom' && <CompareButton config={c} busy={run.verdict === 'Running'} />}
            {demo ? (
              <button className="btn" onClick={() => downloadReport(run.id)}>
                <Download size={15} />
                Export JSON
              </button>
            ) : (
              <a href={'/api/report?run=' + run.id} download className="btn">
                <Download size={15} />
                Export JSON
              </a>
            )}
            <button className="btn" onClick={() => start(c)}>
              <RotateCcw size={15} />
              Run again
            </button>
          </div>
        </div>
        <div className="report-body">
          {run.recovery && (
            <div className="note">
              <b>Original run</b>
              <Badge value={run.verdict} /> {s.attempts} requests · {s.issues} issues <b>After replay</b>
              <Badge value={run.recovery.verdict} /> {run.recovery.stats.attempts} requests ·{' '}
              {run.recovery.stats.issues} issues. Metrics below show the original run. Transactions show
              current results.
            </div>
          )}
          <p>{scenarios[c.scenario][1]}</p>
          <div className="metadata">
            <span>{targets[c.target]}</span>
            <span>₹{num(c.amount)} per payment</span>
            <span>
              {c.count} {c.count === 1 ? 'transaction' : 'transactions'}
            </span>
            <span>{c.concurrency} parallel</span>
            <span>
              {c.retries} {c.retries === 1 ? 'retry' : 'retries'}
            </span>
            {!baseline(c.scenario) && <span>{c.injection}% injection</span>}
            {(c.scenario === 'delayed' || c.scenario === 'stuck') && <span>{c.delay} ms delay</span>}
            {c.retries > 0 && (
              <span>
                {c.policy ?? 'exponential'} · {c.backoff ?? 100} ms
              </span>
            )}
            {c.scenario === 'concurrent' && <span>{c.copies} copies</span>}
            <span>{stamp(run.started)}</span>
            <span>{run.ended ? duration(run.ended - run.started) : 'Running'}</span>
          </div>
          {run.verdict === 'Running' ? (
            <progress max={c.count} value={s.completed} />
          ) : (
            <div className={'note ' + (bad ? 'warn' : '')}>
              {bad ? <TriangleAlert /> : <ShieldCheck />}
              <div>
                {run.verdict === 'Unverified'
                  ? 'Evidence is inconclusive. Open the transaction to check the receipts, state lookup or signature control.'
                  : scenarios[c.scenario][2]}
              </div>
              {c.target === 'faulty' && (
                <button className="text-link" onClick={() => start({ ...c, target: 'fixed' })}>
                  Try corrected backend <ArrowRight size={16} />
                </button>
              )}
            </div>
          )}
        </div>
        <div className="metrics">
          {Object.entries(measures(run)).map(([title, value]) => (
            <div key={title} title={descriptions[title]} tabIndex={0}>
              <span>{title}</span>
              <b>{value}</b>
            </div>
          ))}
        </div>
      </section>
      <Transactions run={run.id} version={version} />
    </>
  )
}
