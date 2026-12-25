import type { Group } from '../shared/findings.js'
import { FindingList, descriptions } from './findings.js'
import { useId, useState } from 'react'
import type { ReactNode } from 'react'
import {
  Activity,
  ArrowRight,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  CreditCard,
  Gauge,
  Info,
  ShieldCheck,
  TriangleAlert,
  Webhook,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { states, targets, scenarios } from '../shared/model.js'
import type { Run, State } from '../shared/model.js'
import {
  useData,
  Badge,
  Empty,
  Pages,
  ScenarioName,
  SearchBox,
  duration,
  num,
  pct,
  relative,
  runId,
  stamp,
  stateColors,
  stateLabels,
} from './ui.js'

export function Select({
  value,
  onChange,
  options,
  icon,
  label,
}: {
  value: string
  onChange: (v: string) => void
  options: string[]
  icon?: ReactNode
  label: string
}) {
  return (
    <label className="select">
      {icon}
      {value}
      <ChevronDown size={15} />
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((v) => (
          <option key={v}>{v}</option>
        ))}
      </select>
    </label>
  )
}
export function Period({ value, change }: { value: string; change: (s: string) => void }) {
  return (
    <Select
      value={value}
      onChange={change}
      options={['Last 24 hours', 'Last 7 days', 'Last 30 days', 'All time']}
      label="Time period"
      icon={<CalendarDays size={16} />}
    />
  )
}

function curve(points: number[], width: number, height: number, max: number, area: boolean) {
  if (!points.length) return ''
  if (points.length === 1) points = [points[0], points[0]]
  const dx = width / (points.length - 1)
  const yy = points.map((p) => height - (p * height) / max)
  // Horizontal tangents at extrema keep curves inside observed bounds.
  const slopes = yy.map((y, i) =>
    i > 0 && i < yy.length - 1 && (y - yy[i - 1]) * (yy[i + 1] - y) > 0 ? (yy[i + 1] - yy[i - 1]) / 6 : 0,
  )
  let path = 'M0 ' + yy[0]
  for (let i = 1; i < yy.length; i++)
    path +=
      ' C' +
      (i - 2 / 3) * dx +
      ' ' +
      (yy[i - 1] + slopes[i - 1]) +
      ' ' +
      (i - 1 / 3) * dx +
      ' ' +
      (yy[i] - slopes[i]) +
      ' ' +
      i * dx +
      ' ' +
      yy[i]
  return path + (area ? ' L' + width + ' ' + height + ' L0 ' + height + ' Z' : '')
}
function Series({
  points,
  color,
  max,
  width = 600,
  height = 180,
  small = false,
}: {
  points: number[]
  color: string
  max: number
  width?: number
  height?: number
  small?: boolean
}) {
  const id = useId()
  return (
    <>
      <defs>
        <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity={small ? 0.22 : 0.21} />
          <stop offset="100%" stopColor={color} stopOpacity=".012" />
        </linearGradient>
      </defs>
      <path d={curve(points, width, height, max, true)} fill={'url(#' + id + ')'} />
      <path
        d={curve(points, width, height, max, false)}
        fill="none"
        stroke={color}
        strokeWidth={small ? 1.8 : 2.4}
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </>
  )
}
function Stat({
  title,
  Icon,
  hue,
  metric,
  unit,
  detail,
  points,
}: {
  title: string
  Icon: LucideIcon
  hue: string
  metric: string
  unit?: string
  detail: string
  points: number[]
}) {
  return (
    <section className={'card stat ' + hue}>
      <div className="stat-head" title={descriptions[title]} tabIndex={0}>
        <span className="tile">
          <Icon size={18} />
        </span>
        {title}
      </div>
      <div className="stat-line">
        <b>
          {metric}
          {unit && <span>{unit}</span>}
        </b>
        {points.length > 1 && (
          <svg viewBox="0 0 100 38" preserveAspectRatio="none" aria-hidden="true">
            <Series
              points={points}
              max={Math.max(1, ...points)}
              width={100}
              height={38}
              small
              color="var(--tone)"
            />
          </svg>
        )}
      </div>
      <div className="detail">{detail}</div>
    </section>
  )
}

function ActivityChart({ runs }: { runs: Run[] }) {
  const [range, setRange] = useState('Last 25 runs')
  const [hover, setHover] = useState<number | null>(null)
  const [view, show] = useState('Deliveries')
  const data = runs.slice(0, parseInt(range.split(' ')[1])).reverse()
  const latency = view === 'Latency'
  const a = data.map((r) => (latency ? r.stats.latency / (r.stats.responses || 1) : r.stats.delivered))
  const b = data.map((r) => (latency ? (r.stats.p95 ?? 0) : r.stats.attempts - r.stats.delivered))
  const peak = Math.max(...a, ...b, 4)
  const step =
    [1, 2, 5, 10, 15, 20, 25, 30, 40, 50, 75, 100, 150, 200, 250, 300, 400, 500, 750, 1000].find(
      (x) => x * 4 >= peak,
    ) ?? Math.ceil(peak / 4)
  const max = step * 4
  const id = hover === null ? null : Math.min(hover, data.length - 1)
  const pos = (i: number) => (data.length === 1 ? 50 : (100 * i) / (data.length - 1))
  const labels = latency ? ['Average', 'P95'] : ['Delivered', 'Failed']
  const colors = ['#ff622d', '#9074f9']
  return (
    <section className="card activity">
      <div className="section-head">
        <h2>Webhook activity</h2>
        <Select
          label="Runs to plot"
          options={['Last 10 runs', 'Last 25 runs', 'Last 50 runs']}
          value={range}
          onChange={(v) => {
            setHover(null)
            setRange(v)
          }}
        />
      </div>
      <div className="legend">
        {labels.map((label, i) => (
          <span key={label}>
            <i style={{ background: colors[i] }} />
            {label}
          </span>
        ))}
        <button className="switch" onClick={() => show(latency ? 'Deliveries' : 'Latency')}>
          {latency ? <Activity /> : <Gauge />}
          {latency ? 'Show deliveries' : 'Show latency'}
        </button>
      </div>
      {data.length ? (
        <div
          className="plot"
          tabIndex={0}
          role="group"
          aria-label="Webhook measurements by run. Use arrow keys to inspect runs."
          onMouseMove={(e) => {
            const box = e.currentTarget.getBoundingClientRect()
            setHover(
              Math.max(
                0,
                Math.min(
                  data.length - 1,
                  Math.round(((e.clientX - box.left) / box.width) * (data.length - 1)),
                ),
              ),
            )
          }}
          onMouseLeave={() => setHover(null)}
          onBlur={() => setHover(null)}
          onKeyDown={(e) => {
            if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
              e.preventDefault()
              setHover(
                Math.max(
                  0,
                  Math.min(data.length - 1, (id ?? data.length - 1) + (e.key === 'ArrowLeft' ? -1 : 1)),
                ),
              )
            }
          }}
        >
          {[0, 1, 2, 3, 4].map((i) => (
            <div className="gridline" key={i} style={{ bottom: i * 25 + '%' }}>
              <span>
                {i * step}
                {latency ? 'ms' : ''}
              </span>
            </div>
          ))}
          <svg viewBox="0 0 600 180" preserveAspectRatio="none" aria-hidden="true">
            <Series points={a} max={max} color={colors[0]} />
            <Series points={b} max={max} color={colors[1]} />
          </svg>
          {Array.from(
            new Set(Array.from({ length: 7 }, (_, i) => Math.round(((data.length - 1) * i) / 6))),
          ).map((i) => (
            <span key={i} className="tick" style={{ left: pos(i) + '%' }}>
              #{String(data[i].id).padStart(2, '0')}
            </span>
          ))}
          {id !== null && (
            <div className="cursor" style={{ left: pos(id) + '%' }}>
              {[a, b].map((set, i) => (
                <i key={i} style={{ bottom: (set[id] / max) * 100 + '%', background: colors[i] }} />
              ))}
              <div className={'tip ' + (pos(id) > 54 ? 'left' : '')} role="status">
                <b>{runId(data[id].id)}</b>
                {[a, b].map((set, i) => (
                  <span key={i}>
                    {labels[i]}{' '}
                    <strong>
                      {latency && !data[id].stats.responses ? '—' : num(set[id]) + (latency ? ' ms' : '')}
                    </strong>
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : (
        <Empty>No deliveries yet.</Empty>
      )}
    </section>
  )
}

function Donut({ runs }: { runs: Run[] }) {
  const [focus, set] = useState<State | null>(null)
  const counts = states.map((s) => runs.reduce((n, r) => n + (r.stats.states[s] || 0), 0))
  const total = counts.reduce((a, b) => a + b)
  let offset = 0
  return (
    <section className="card donut">
      <div className="section-head">
        <h2>Payment status</h2>
        <span
          className="info"
          title="Latest reported payment state. Rejected signatures and absent receipts have no payment state."
        >
          <Info size={16} />
        </span>
      </div>
      <div className="distribution">
        <div className="ring">
          <svg viewBox="0 0 120 120" aria-label="Payment status breakdown">
            {!total && <circle cx="60" cy="60" r="49" fill="none" stroke="var(--border)" strokeWidth="14" />}
            {states.map((state, i) => {
              if (!counts[i]) return null
              const length = (100 * counts[i]) / total
              const gap = counts[i] === total ? 0 : Math.min(0.7, length * 0.22)
              const start = offset
              offset += length
              return (
                <circle
                  key={state}
                  transform="rotate(-90 60 60)"
                  cx="60"
                  cy="60"
                  r="49"
                  pathLength={100}
                  fill="none"
                  stroke={stateColors[state]}
                  strokeWidth={focus === state ? 17 : 14}
                  strokeDasharray={`${length - gap} ${100 - length + gap}`}
                  strokeDashoffset={-start - gap / 2}
                  opacity={!focus || focus === state ? 1 : 0.38}
                  onMouseEnter={() => set(state)}
                  onMouseLeave={() => set(null)}
                />
              )
            })}
          </svg>
          <div>
            <strong>{focus ? pct(counts[states.indexOf(focus)], total) : num(total)}</strong>
            <span>{focus ? stateLabels[focus] : 'Total payments'}</span>
          </div>
        </div>
        <div className="breakdown">
          {states.map((s, i) => (
            <a
              key={s}
              href={'#transactions/' + s}
              onMouseEnter={() => set(s)}
              onMouseLeave={() => set(null)}
              onFocus={() => set(s)}
              onBlur={() => set(null)}
              title={'All ' + stateLabels[s].toLowerCase() + ' payments'}
            >
              <i style={{ background: stateColors[s] }} />
              {stateLabels[s]}
              <b>{num(counts[i])}</b>
              <span>{total ? Math.round((100 * counts[i]) / total) + '%' : '—'}</span>
            </a>
          ))}
        </div>
      </div>
    </section>
  )
}

export function Runs({ runs, recent = false }: { runs: Run[]; recent?: boolean }) {
  const [q, search] = useState('')
  const [status, filter] = useState('All statuses')
  const [offset, page] = useState(0)
  const list = runs.filter(
    (r) =>
      (status === 'All statuses' || r.verdict === status) &&
      [scenarios[r.config.scenario][0], runId(r.id), targets[r.config.target]]
        .join(' ')
        .toLowerCase()
        .includes(q.toLowerCase()),
  )
  return (
    <section className="card records">
      <div className="section-head">
        <h2>{recent ? 'Recent simulations' : 'Simulation history'}</h2>
        {recent ? (
          <a href="#simulations" className="text-link">
            View all <ArrowRight size={15} />
          </a>
        ) : (
          <div className="actions">
            <SearchBox
              value={q}
              set={(s) => {
                search(s)
                page(0)
              }}
              placeholder="Search simulations"
            />
            <Select
              value={status}
              options={['All statuses', 'Passed', 'Failed', 'Unverified', 'Running', 'Interrupted']}
              onChange={(s) => {
                filter(s)
                page(0)
              }}
              label="Run status"
            />
          </div>
        )}
      </div>
      {!list.length ? (
        <Empty>
          {runs.length ? 'No matching runs.' : 'No simulations yet. Start a new simulation to see results.'}
        </Empty>
      ) : (
        <>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Scenario</th>
                  <th>Run ID</th>
                  {!recent && <th>Endpoint</th>}
                  <th>Status</th>
                  <th>Transactions</th>
                  <th>Issues</th>
                  <th>Duration</th>
                  <th>Started</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.slice(offset, offset + (recent ? 5 : 20)).map((r) => (
                  <tr key={r.id} className="click" onClick={() => (location.hash = 'run/' + r.id)}>
                    <td>
                      <a href={'#run/' + r.id}>
                        <ScenarioName name={r.config.scenario} />
                      </a>
                    </td>
                    <td className="mono">{runId(r.id)}</td>
                    {!recent && <td>{targets[r.config.target]}</td>}
                    <td>
                      <Badge value={r.verdict} />
                    </td>
                    <td>
                      {r.verdict === 'Running' ? r.stats.completed + '/' : ''}
                      {r.config.count}
                    </td>
                    <td className={r.stats.issues ? 'issue' : ''}>{r.stats.issues}</td>
                    <td>{r.ended ? duration(r.ended - r.started) : '…'}</td>
                    <td title={stamp(r.started)}>{relative(r.started)}</td>
                    <td>
                      <ChevronRight size={16} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!recent && <Pages total={list.length} offset={offset} onPage={page} />}
        </>
      )}
    </section>
  )
}
export function Dashboard({ runs, version }: { runs: Run[]; version: number }) {
  const { value, error } = useData<Group[]>('findings', version)
  const scope = new Set(runs.map((r) => r.id))
  const findings = value?.filter((g) => scope.has(g.runId))
  const critical = new Map<number, number>()
  for (const g of findings ?? [])
    if (g.severity === 'Critical') critical.set(g.runId, (critical.get(g.runId) ?? 0) + g.count)
  const totals = runs.reduce(
    (a, { stats: s }) => ({
      tx: a.tx + s.completed,
      attempts: a.attempts + s.attempts,
      delivered: a.delivered + s.delivered,
      verified: a.verified + s.verified,
      consistent: a.consistent + s.consistent,
      issues: a.issues + s.issues,
    }),
    { tx: 0, attempts: 0, delivered: 0, verified: 0, consistent: 0, issues: 0 },
  )
  const trend = runs
    .slice(0, 20)
    .reverse()
    .map((r) => r.stats)
  return (
    <>
      <div className="kpis">
        <Stat
          title="Total transactions"
          Icon={CreditCard}
          hue="orange"
          metric={num(totals.tx)}
          detail={num(runs.length) + ' simulation runs'}
          points={trend.map((s) => s.completed)}
        />
        <Stat
          title="Delivery success"
          Icon={Webhook}
          hue="green"
          metric={pct(totals.delivered, totals.attempts)}
          detail={num(totals.attempts) + ' webhook attempts'}
          points={trend.map((s) => (100 * s.delivered) / (s.attempts || 1))}
        />
        <Stat
          title="Consistency"
          Icon={ShieldCheck}
          hue="blue"
          metric={pct(totals.consistent, totals.verified)}
          detail={num(totals.verified) + ' verified payments'}
          points={trend.filter((s) => s.verified).map((s) => (100 * s.consistent) / s.verified)}
        />
        <Stat
          title="Critical issues"
          Icon={TriangleAlert}
          hue="red"
          metric={findings ? num([...critical.values()].reduce((n, x) => n + x, 0)) : '—'}
          detail={num(totals.issues) + ' original issues · all levels'}
          points={
            findings
              ? runs
                  .slice(0, 20)
                  .reverse()
                  .map((r) => critical.get(r.id) ?? 0)
              : []
          }
        />
      </div>
      <div className="charts">
        <ActivityChart runs={runs} />
        <Donut runs={runs} />
      </div>
      <FindingList compact value={findings} error={error} />
      <Runs runs={runs} recent />
    </>
  )
}
