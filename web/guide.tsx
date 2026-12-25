import { useEffect, useState } from 'react'
import { ArrowRight, ChevronRight, GitCompare, Pause, Play, RotateCcw, ShieldCheck } from 'lucide-react'
import { defaults, scenarios, ok, negative, rejected, targets } from '../shared/model.js'
import type { Config, Transaction, Run, Scenario } from '../shared/model.js'
import { api, Badge, Empty, ms, num, pct, runId, useData } from './ui.js'

export function CompareButton({ config = defaults, busy }: { config?: Config; busy: boolean }) {
  const [loading, set] = useState(false)
  const [error, fail] = useState('')
  return (
    <>
      <button
        className="btn"
        disabled={loading || busy}
        onClick={async () => {
          set(true)
          fail('')
          try {
            const [a, b] = await api<Run[]>('compare', config)
            location.hash = 'guide/' + a.id + '/' + b.id
          } catch (e) {
            fail((e as Error).message)
          } finally {
            set(false)
          }
        }}
      >
        <GitCompare size={16} />
        {loading ? 'Testing both…' : 'Compare backends'}
      </button>
      {error && (
        <span className="issue" role="alert">
          {error}
        </span>
      )}
    </>
  )
}

export function Flow({ tx }: { tx: Transaction }) {
  const attempts = tx.events
    .flatMap((e) => e.attempts.map((a) => ({ a, e })))
    .sort((x, y) => (x.a.sequence ?? 0) - (y.a.sequence ?? 0) || x.a.at - y.a.at)
  const steps = [
    {
      label: 'Payment',
      value: '₹' + num(tx.events[0].payload.data.amount / 100),
      note: tx.id,
      style: 'blue',
    },
    ...attempts.map(({ e, a }) => {
      const accepted = negative(a.probe) ? rejected(a) : ok(a)
      const side = a.result
      return {
        label: a.probe ?? (a.kind === 'initial' ? e.payload.type : a.kind),
        value: a.code ? 'HTTP ' + a.code : (a.error ?? 'No response'),
        note: [
          e.payload.id,
          'v' + e.payload.data.version,
          ms(a.ms),
          a.committedBeforeError
            ? 'Order committed before error'
            : side
              ? side.state +
                ' · ' +
                side.orders +
                (side.orders === 1 ? ' order · ' : ' orders · ') +
                side.refunds +
                ' refunds' +
                (side.duplicate ? ' · Repeat ignored' : '')
              : a.error,
        ]
          .filter(Boolean)
          .join(' · '),
        style: !accepted
          ? 'red'
          : a.kind === 'retry' || a.kind === 'replay'
            ? 'blue'
            : side?.duplicate || a.kind === 'duplicate'
              ? 'violet'
              : side?.state === 'pending'
                ? 'amber'
                : 'green',
      }
    }),
    {
      label: 'Outcome',
      value: tx.verdict,
      note:
        tx.issues.join(' · ') ||
        tx.inconclusive ||
        (tx.actual
          ? tx.actual.state +
            ' · ' +
            tx.actual.orders +
            (tx.actual.orders === 1 ? ' order · ' : ' orders · ') +
            tx.actual.refunds +
            ' refunds'
          : 'Check delivery evidence'),
      style: tx.verdict === 'Passed' ? 'green' : tx.verdict === 'Failed' ? 'red' : 'amber',
    },
  ]
  const [selected, show] = useState(-1)
  const [playing, play] = useState(false)
  const i = selected < 0 ? steps.length - 1 : Math.min(selected, steps.length - 1)
  useEffect(() => {
    if (!playing) return
    if (i === steps.length - 1) {
      play(false)
      return
    }
    const timer = setTimeout(() => show(i + 1), 1350)
    return () => clearTimeout(timer)
  }, [playing, i, steps.length])
  const states = attempts.filter(({ a }) => !a.probe && a.result).map(({ a }) => a.result!.state)
  return (
    <div className="card flow">
      <div className="section-head">
        <h2>Payment flow</h2>
        <div className="actions">
          <button
            className="icon"
            title="Restart flow"
            aria-label="Restart flow"
            onClick={() => {
              show(0)
              play(true)
            }}
          >
            <RotateCcw />
          </button>
          <button
            className="btn"
            onClick={() => {
              if (i === steps.length - 1) show(0)
              play(!playing)
            }}
          >
            {playing ? <Pause size={14} /> : <Play size={14} />}
            {playing ? 'Pause' : 'Play'}
          </button>
        </div>
      </div>
      <div className="steps">
        {steps.map((step, j) => (
          <button
            key={j}
            aria-pressed={j === i}
            className={step.style + (j > i ? ' waiting' : '')}
            onClick={() => {
              show(j)
              play(false)
            }}
          >
            <small>
              {j + 1} · {step.label}
            </small>
            <strong>{step.value}</strong>
          </button>
        ))}
      </div>
      <div className="step-info" aria-live="polite">
        {steps[i].note}
      </div>
      {!!states.length && (
        <div className="state-path">
          <small>Observed states</small>
          {states.map((s, j) => (
            <span key={j}>
              <ChevronRight size={13} />
              <Badge value={s} />
            </span>
          ))}
        </div>
      )}
    </div>
  )
}
type Report = { run: Run; transactions: Transaction[] }
const lessons: Scenario[] = ['duplicate', 'crash', 'reordered', 'invalid', 'refund']
function Pair({ a, b }: { a: Report; b: Report }) {
  const [index, select] = useState(0)
  return (
    <>
      <section className="card prose">
        <h2>
          <ShieldCheck size={18} />
          What changed?
        </h2>
        <p>{scenarios[a.run.config.scenario][2]}</p>
        {a.transactions.length > 1 && (
          <label>
            Inspect payment{' '}
            <select value={index} onChange={(e) => select(+e.target.value)}>
              {a.transactions.map((t, i) => (
                <option value={i} key={t.id}>
                  {i + 1} · {scenarios[t.scenario][0]}
                </option>
              ))}
            </select>
          </label>
        )}
      </section>
      <div className="pair">
        {[a, b].map(({ run, transactions }) => {
          const tx = transactions[index],
            s = run.stats
          return (
            <section key={run.id} className="card receipt">
              <div className="section-head">
                <h2>{targets[run.config.target]}</h2>
                <Badge value={run.verdict} />
              </div>
              <div className="pair-stats">
                {[
                  ['Delivery', pct(s.delivered, s.attempts)],
                  ['Consistency', pct(s.consistent, s.verified)],
                  ['Issues', s.issues],
                ].map(([label, value]) => (
                  <div key={label}>
                    <small>{label}</small>
                    <b>{value}</b>
                  </div>
                ))}
              </div>
              <Flow tx={tx} key={tx.id} />
              <div className="prose">
                <h3>
                  {tx.actual?.orders ?? '—'} {tx.actual?.orders === 1 ? 'order' : 'orders'} ·{' '}
                  {tx.actual?.refunds ?? '—'} refunds
                </h3>
                <p>{tx.issues.join(' · ') || tx.inconclusive || 'Expected outcome confirmed.'}</p>
                <details>
                  <summary>Receiver logic · simplified</summary>
                  <pre>
                    {run.config.target === 'faulty'
                      ? 'applyPayment(event)\nacknowledge()'
                      : 'verifySignature(request)\ntransaction(() => {\n  if (claim(event.id) && validTransition(event))\n    applyPayment(event)\n})\nacknowledge()'}
                  </pre>
                </details>
                <div className="actions">
                  <a href={'#run/' + run.id}>{runId(run.id)} report</a>
                  <a href={'#transaction/' + tx.id}>
                    Inspect transaction <ArrowRight size={14} />
                  </a>
                </div>
              </div>
            </section>
          )
        })}
      </div>
    </>
  )
}
function Evidence({ ids }: { ids: number[] }) {
  const a = useData<Report>('report?run=' + ids[0], 0),
    b = useData<Report>('report?run=' + ids[1], 0)
  if (!a.value || !b.value) return <Empty loading={!a.error && !b.error} error={a.error || b.error} />
  if (
    a.value.run.config.target !== 'faulty' ||
    b.value.run.config.target !== 'fixed' ||
    a.value.transactions.length !== b.value.transactions.length ||
    a.value.run.config.scenario !== b.value.run.config.scenario
  )
    return <Empty>Choose matching demo runs.</Empty>
  return (
    <>
      <h2>{scenarios[a.value.run.config.scenario][0]}</h2>
      <Pair a={a.value} b={b.value} />
    </>
  )
}
export function Guide({ ids, busy, initial }: { ids: number[]; busy: boolean; initial?: Scenario }) {
  const [selection, choose] = useState<Scenario>()
  const scenario = selection ?? initial ?? 'duplicate'
  return (
    <>
      <section className="card prose guide">
        <h2>
          {scenario === 'duplicate' ? 'Can two HTTP 200s hide a duplicate order?' : scenarios[scenario][0]}
        </h2>
        <p>
          A ₹1,000 payment should create one order. A webhook tells the shop that payment succeeded. When
          delivery is uncertain, the gateway may send that notification again.
        </p>
        <div className="actions">
          {(initial && !lessons.includes(initial) ? [initial, ...lessons] : lessons).map((s) => (
            <button className={'btn ' + (scenario === s ? 'picked' : '')} key={s} onClick={() => choose(s)}>
              {scenarios[s][0]}
            </button>
          ))}
        </div>
        <p>
          {scenarios[scenario][1]} Run both built-in receivers, play the delivery steps, then compare business
          outcomes.
        </p>
        <div className="actions">
          <CompareButton busy={busy} config={{ ...defaults, scenario }} />
          <a href="#docs">How to read the results</a>
        </div>
      </section>
      {ids.length === 2 && scenario === initial && <Evidence ids={ids} />}
      <section className="card prose">
        <h2>Payment state machine</h2>
        <div className="state-path">
          <Badge value="pending" />
          <ArrowRight size={16} />
          <Badge value="succeeded" />
          <ArrowRight size={16} />
          <Badge value="refunded" />
        </div>
        <div className="state-path">
          <Badge value="pending" />
          <ArrowRight size={16} />
          <Badge value="failed" /> or <Badge value="cancelled" />
        </div>
        <p>
          A confirmation can arrive first. Older pending updates must never undo a successful payment. A full
          refund closes the balance.
        </p>
      </section>
    </>
  )
}
