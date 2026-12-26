import { demo, repository } from './platform.js'
import { Jobs } from './jobs.js'
import { ListChecks, Radio } from 'lucide-react'
import { Findings } from './findings.js'
import { TriangleAlert } from 'lucide-react'
import { Experiments } from './experiments.js'
import { Guide, CompareButton } from './guide.js'
import { createRoot } from 'react-dom/client'
import { useEffect, useState } from 'react'
import {
  Bell,
  BookOpen,
  Box,
  ChartNoAxesCombined,
  Check,
  ChevronRight,
  ClipboardList,
  CreditCard,
  FlaskConical,
  Inbox,
  LayoutDashboard,
  Menu,
  Moon,
  PanelLeft,
  Plug,
  Plus,
  Settings,
  Sun,
  Webhook,
} from 'lucide-react'
import { defaults, targets } from '../shared/model.js'
import type { Config, Summary } from '../shared/model.js'
import { Dashboard, Period, Runs } from './dashboard.js'
import { Benchmarks, Report, Simulation } from './simulation.js'
import { AuditLog, Logs, Timeline, Transactions } from './timeline.js'
import { Dialog, Empty, runId, useData } from './ui.js'
import './style.css'
import './features.css'

const links = {
  jobs: [ListChecks, 'Background jobs', 'Submit isolated workloads to the PostgreSQL worker queue.'],
  findings: [TriangleAlert, 'Findings', 'Investigate payment errors, delivery gaps and slow responses.'],
  guide: [BookOpen, 'Guided demo', 'Follow one payment through two receivers and inspect each decision.'],
  dashboard: [LayoutDashboard, 'Dashboard', 'Monitor payment simulations and webhook reliability.'],
  simulations: [
    FlaskConical,
    'Simulations',
    'Review test runs and compare expected outcomes with actual results.',
  ],
  transactions: [CreditCard, 'Transactions', 'Inspect payment states, event sequences and side effects.'],
  log: [Webhook, 'Webhook logs', 'Explore individual requests, response codes and delivery times.'],
  dead: [Inbox, 'Dead letter queue', 'Inspect undelivered events and replay them after recovery.'],
  endpoints: [
    Plug,
    'Endpoints',
    demo
      ? 'Choose one of the two built-in receivers.'
      : 'Choose a demo receiver or configure your own sandbox.',
  ],
  benchmarks: [
    ChartNoAxesCombined,
    'Benchmarks',
    'Compare measured reliability and performance across simulations.',
  ],
  audit: [ClipboardList, 'Audit log', 'Track simulation and replay activity in this workspace.'],
  docs: [BookOpen, 'Documentation', 'A quick guide to testing payment reliability with EventProof.'],
  settings: [Settings, 'Settings', 'Manage this browser’s workspace preferences.'],
} as const
type Route = keyof typeof links
type Theme = 'light' | 'dark'
const liveURL = document.querySelector<HTMLMetaElement>('meta[name="eventproof-live"]')?.content
function Sandbox() {
  return (
    <a href="#endpoints" className="sandbox">
      <div>
        <Box size={16} /> Sandbox mode
      </div>
      <span>Simulated payments only</span>
      <svg viewBox="0 0 200 72" aria-hidden="true" fill="none" stroke="currentColor">
        <g opacity=".34" strokeWidth=".75">
          {Array.from({ length: 16 }, (_, i) => (
            <g key={i}>
              <path d={`M${i * 26 - 160} 72l156 -78`} />
              <path d={`M${i * 26 - 20} 72l-156 -78`} />
            </g>
          ))}
        </g>
        {[
          [35, 49],
          [165, 40],
          [100, 24],
        ].map(([x, y], i) => (
          <g key={i} transform={`translate(${x} ${y}) scale(${i === 2 ? 1 : 0.66})`} strokeLinejoin="round">
            {[20, 10, 0].map((z) => (
              <g key={z} transform={`translate(0 ${z})`}>
                <path d="M-41 0v6L0 26 41 6V0" fill="var(--p2)" />
                <path d="M0 20v6M-41 0 0-20 41 0 0 20Z" fill="var(--p1)" />
              </g>
            ))}
            <path d="M-13 0-1 6 14-3" strokeWidth="3" strokeLinecap="round" />
          </g>
        ))}
      </svg>
    </a>
  )
}
function Endpoints({ summary, choose }: { summary: Summary; choose: (t: Config['target']) => void }) {
  return (
    <>
      <section className="card endpoints">
        {(Object.keys(targets) as Config['target'][]).map((t) => (
          <article key={t}>
            <span className={'tile ' + (t === 'custom' ? 'blue' : t === 'faulty' ? 'orange' : 'green')}>
              <Plug size={18} />
            </span>
            <div>
              <h3>{targets[t]}</h3>
              <p>
                {t === 'faulty'
                  ? 'Accepts invalid signatures, stale updates and repeated side effects.'
                  : t === 'fixed'
                    ? 'Verifies signatures, claims events atomically and enforces payment state transitions.'
                    : summary.endpoint || 'No external sandbox configured.'}
              </p>
            </div>
            {t === 'custom' && !summary.endpoint ? (
              <a className="btn" href="#docs">
                Setup guide
              </a>
            ) : (
              <button className="btn" onClick={() => choose(t)}>
                Test endpoint
              </button>
            )}
          </article>
        ))}
      </section>
      <Setup hosted={!!summary.expires} />
    </>
  )
}
function Setup({ hosted = false }: { hosted?: boolean }) {
  if (hosted)
    return (
      <section className="card prose">
        <h2>Live sandbox</h2>
        <p>
          Both built-in receivers process signed HTTP requests on this server. Only simulated INR payments are
          used. Sessions last up to two hours. Export reports before leaving.
        </p>
        <p>
          Run up to 20 payments with four parallel transactions, four copies, a 1,500 ms delay and a 500 ms
          base wait. Each session allows 60 runs, jobs and replays combined.
        </p>
        <p>
          External testing requires a dedicated receiver configured by the operator and verified by its owner.
          Only use it with permission. Never enter customer data or real credentials.
        </p>
        <a href={repository + '/blob/main/docs/hosting.md#guardrails-and-optional-external-receiver'}>
          Endpoint verification
        </a>
      </section>
    )
  if (demo)
    return (
      <section className="card prose">
        <h2>About this browser demo</h2>
        <p>
          This tab runs the simulation engine against an in-memory SQLite ledger. HTTP responses and network
          faults are simulated. Reloading starts a fresh session.
        </p>
        <p>
          For real HTTP delivery to your authorized sandbox, follow the{' '}
          <a href={repository + '/blob/main/docs/integration.md'}>local setup guide</a>.
        </p>
      </section>
    )
  return (
    <section className="card prose">
      <h2>Connect a sandbox</h2>
      <p>
        Set <code>SANDBOX_URL</code> to one exact HTTPS address or a loopback HTTP listener you control. Use a
        dedicated test receiver. Set <code>SANDBOX_SECRET</code> to a shared test key, then restart the
        server.
      </p>
      <pre>{`# PowerShell · use the same test secret in the receiver
$env:SANDBOX_URL = "http://127.0.0.1:4000/webhooks"
$env:SANDBOX_SECRET = node -e "console.log('whsec_'+require('node:crypto').randomBytes(32).toString('base64'))"
npm start`}</pre>
      <p>
        Verify the Standard Webhooks v1 signature over the event ID, Unix timestamp and exact request body.
        All payment amounts are in paise. Inspect a demo transaction for an example payload.
      </p>
      <h3>Return a JSON receipt</h3>
      <pre>{'{"state":"succeeded","orders":1,"refunds":0,"duplicate":false}'}</pre>
      <p>
        Use transaction totals after the operation. A successful HTTP response without a valid receipt
        confirms delivery only. Supply refundedAmount in paise when testing partial refunds.
      </p>
      <p>
        Optionally set <code>SANDBOX_VERIFY_URL</code> to a separate path on the same origin. It receives a
        signed POST with the transaction ID after delivery. Return the same transactionId and the latest
        committed totals. A missing or mismatched lookup leaves the outcome unverified.
      </p>
      <p>
        Signature tests send one valid control to a separate test payment and four invalid requests. Accept
        the control with 2xx and reject the other four with 400, 401 or 403. Rejecting everything is
        inconclusive.
      </p>
    </section>
  )
}
function Docs({ hosted }: { hosted: boolean }) {
  return (
    <>
      <section className="card prose">
        <h2>Test duplicate handling</h2>
        <p>
          <a href="#guide">Guided demo</a> · <a href="./openapi.json">OpenAPI specification</a> ·{' '}
          {demo ? <a href={repository}>Source on GitHub</a> : <a href="/metrics">Prometheus metrics</a>}
        </p>
        <ol>
          <li>
            Start a new simulation with <b>Duplicate payment</b> and the faulty backend.
          </li>
          <li>Open the transaction. Expand both attempts and compare the order counts.</li>
          <li>
            Use <b>Try corrected backend</b> in the run report. Compare both runs in{' '}
            <a href="#benchmarks">Benchmarks</a>.
          </li>
        </ol>
        <h3>Recover a failed webhook</h3>
        <p>
          Run <b>Endpoint outage</b> to exhaust automatic retries. Open the{' '}
          <a href="#dead">dead letter queue</a>, select the payment, then recover the event. Replays reuse the
          original ID and body. Reports keep the original verdict and show the latest recovery separately.
          Export JSON to review every replay.
        </p>
      </section>
      <Setup hosted={hosted} />
      <section className="card prose">
        <h2>Metric definitions</h2>
        <p>
          Idempotency means only one business operation happens even when the same payment notification is
          received repeatedly. Replay sends a saved event again. The dead letter queue holds events awaiting
          manual recovery.
        </p>
        <p>
          Delivery success counts 2xx responses over attempted requests, including retries and invalid
          signature tests. Recovery counts unique events with a failure followed by success. Withheld events
          count toward recovery but are excluded from requests. Intentional signature rejections are expected.
        </p>
        <p>
          Consistency checks final payment state and business operation counts against the expected outcome
          for transactions with evidence. Precision measures how often a positive duplicate flag was correct.
          Recall measures the share of observed repeats detected. Both use returned duplicate flags and prior
          receipts for the same event ID. For the crash test, a stored order also confirms the first commit.
        </p>
        <p>
          Response time includes reading the response. P95 uses nearest rank. Requests per second includes
          original run time spent waiting for backoff. Recovery attempts appear separately. The original
          execution stays fixed. A dash indicates no eligible samples.
        </p>
      </section>
    </>
  )
}

function App() {
  const [hash, route] = useState(location.hash)
  const [screen, arg] = hash.slice(1).split('/')
  const section: Route =
    screen === 'run'
      ? 'simulations'
      : screen === 'transaction'
        ? 'transactions'
        : Object.hasOwn(links, screen)
          ? (screen as Route)
          : 'dashboard'
  const [theme, toggle] = useState<Theme>(localStorage.getItem('theme') === 'dark' ? 'dark' : 'light')
  const [collapsed, collapse] = useState(false)
  const [mobile, menu] = useState(false)
  const [version, tick] = useState(0)
  const [online, connect] = useState(false)
  const [scope, setScope] = useState('Demo receivers')
  const [period, change] = useState(localStorage.getItem('period') || 'All time')
  const [newRun, start] = useState<Config | true>()
  const [notifications, notify] = useState(false)
  const [, clock] = useState(0)
  const { value: summary, error, version: loaded } = useData<Summary>('summary', version)
  const refresh = () => tick((n) => n + 1)
  useEffect(() => {
    const live = demo ? undefined : new EventSource('/api/live')
    const unsubscribe = demo?.subscribe(refresh)
    if (live) {
      live.onmessage = () => {
        connect(true)
        refresh()
      }
      live.onerror = () => connect(false)
    } else connect(true)
    const navigate = () => {
      route(location.hash)
      menu(false)
      notify(false)
      window.scrollTo(0, 0)
    }
    const timer = setInterval(() => clock((n) => n + 1), 15000)
    window.addEventListener('hashchange', navigate)
    return () => {
      live?.close()
      unsubscribe?.()
      clearInterval(timer)
      window.removeEventListener('hashchange', navigate)
    }
  }, [])
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem('theme', theme)
  }, [theme])
  useEffect(() => {
    localStorage.setItem('period', period)
  }, [period])
  const switchTheme = () => toggle(theme === 'light' ? 'dark' : 'light')
  const runs = summary?.runs ?? []
  const run = runs.find((r) => r.id === Number(arg))
  const detail = screen === 'run' || screen === 'transaction'
  const title =
    screen === 'run' ? runId(+arg) : screen === 'transaction' ? 'Transaction details' : links[section][1]
  useEffect(() => {
    document.title = title + ' · EventProof'
  }, [title])
  const nav = (names: Route[]) =>
    names.map((key) => {
      const [Icon, label] = links[key]
      return (
        <a
          key={key}
          href={'#' + key}
          onClick={() => menu(false)}
          title={
            key === 'dead'
              ? 'Events waiting for recovery after delivery failed.'
              : key === 'log'
                ? 'Inspect or replay a saved event with its original ID.'
                : label
          }
          aria-current={section === key ? 'page' : undefined}
        >
          <Icon size={18} />
          {label}
          {key === 'dead' && !!summary?.dead && <b>{summary.dead}</b>}
        </a>
      )
    })
  const days: Record<string, number> = {
    'Last 24 hours': 1,
    'Last 7 days': 7,
    'Last 30 days': 30,
    'All time': Infinity,
  }
  const shown = runs.filter(
    (r) =>
      (scope === 'Custom endpoint' ? r.config.target === 'custom' : r.config.target !== 'custom') &&
      Date.now() - r.started < days[period] * 86400000,
  )
  function content(data: Summary) {
    if (screen === 'run')
      return run ? (
        <Report run={run} version={version} start={start} />
      ) : (
        <Empty loading={loaded !== version}>
          Run unavailable.{' '}
          <button className="text-link" onClick={refresh}>
            Refresh
          </button>
        </Empty>
      )
    if (screen === 'transaction')
      return <Timeline id={arg} version={version} summary={data} refresh={refresh} />
    switch (section) {
      case 'jobs':
        return data.queue ? (
          <Jobs hosted={!!data.expires} />
        ) : (
          <section className="card prose">
            Enable DATABASE_URL and start a worker to queue demo workloads.
          </section>
        )
      case 'findings':
        return <Findings version={version} />
      case 'guide':
        return (
          <Guide
            initial={data.runs.find((r) => r.id === Number(arg))?.config.scenario}
            ids={hash.slice(1).split('/').slice(1).map(Number)}
            busy={data.busy}
          />
        )
      case 'dashboard':
        if (data.expires && !data.runs.length) return <Guide busy={data.busy} ids={[]} initial={undefined} />
        return <Dashboard runs={shown} version={version} />
      case 'simulations':
        return <Runs runs={runs} />
      case 'transactions':
        return <Transactions version={version} filter={arg ? 'state:' + arg : undefined} />
      case 'dead':
      case 'log':
        return <Logs dead={section === 'dead'} version={version} />
      case 'benchmarks':
        return (
          <>
            <Experiments />
            <Benchmarks runs={runs} />
          </>
        )
      case 'audit':
        return <AuditLog version={version} />
      case 'docs':
        return <Docs hosted={!!data.expires} />
      case 'endpoints':
        return <Endpoints summary={data} choose={(target) => start({ ...defaults, target })} />
      case 'settings':
        return (
          <section className="card prose settings">
            <h2>Appearance</h2>
            <div className="actions">
              {(['light', 'dark'] as const).map((t) => (
                <button key={t} className={'btn ' + (theme === t ? 'picked' : '')} onClick={() => toggle(t)}>
                  {theme === t && <Check size={16} />}
                  {t === 'light' ? 'Light' : 'Dark'}
                </button>
              ))}
            </div>
            <h2>Dashboard time period</h2>
            <Period value={period} change={change} />
            <h2>Sandbox workspace</h2>
            <p>
              This workspace only sends simulated payments. To see available receivers, visit{' '}
              <a href="#endpoints">Endpoints</a>.
            </p>
          </section>
        )
    }
  }
  return (
    <div className={'shell ' + (collapsed ? 'collapsed ' : '') + (mobile ? 'mobile' : '')}>
      {mobile && <button className="backdrop" aria-label="Close navigation" onClick={() => menu(false)} />}
      <aside>
        <a className="brand" href="#dashboard" onClick={() => menu(false)}>
          <img width="32" height="32" src="./logo.svg" alt="" />
          EventProof
        </a>
        <nav>
          <h4>Workspace</h4>
          {nav(['dashboard', 'simulations', 'transactions', 'log', 'dead', 'findings'])}
          <h4>Developer</h4>
          {nav(['endpoints', 'benchmarks', 'audit'])}
          {summary?.queue && nav(['jobs'])}
        </nav>
        <div className="side-foot">
          <Sandbox />
          <nav>{nav(['docs', 'settings'])}</nav>
        </div>
      </aside>
      <div className="workspace">
        <header>
          <button className="icon desktop" onClick={() => collapse(!collapsed)} aria-label="Toggle sidebar">
            <PanelLeft />
          </button>
          <button className="icon mobile-menu" onClick={() => menu(true)} aria-label="Open navigation">
            <Menu />
          </button>
          <em />
          <a className="crumb" href="#dashboard">
            Workspace
          </a>
          <ChevronRight className="crumb" size={14} />
          <a href={'#' + section}>{links[section][1]}</a>
          <div className={'live ' + (!online ? 'offline' : '')}>
            <i />
            {online ? (summary?.busy ? 'Running' : demo ? 'Browser demo' : 'System online') : 'Connecting'}
          </div>
          <em />
          <button
            className="icon"
            onClick={switchTheme}
            aria-label="Toggle color theme"
            title="Toggle color theme"
          >
            {theme === 'light' ? <Moon /> : <Sun />}
          </button>
          <button className="icon bell" aria-label="Notifications" onClick={() => notify(true)}>
            <Bell />
            {!!summary?.dead && <i />}
          </button>
          <a className="avatar" href="#settings" title="EventProof settings">
            EP
          </a>
        </header>
        <main key={hash}>
          <div className="page-head">
            <div>
              {detail && (
                <a className="back" href={'#' + section}>
                  ← {links[section][1]}
                </a>
              )}
              <h1>{title}</h1>
              {!detail && <p>{links[section][2]}</p>}
            </div>
            <div className="actions">
              {section === 'dashboard' && !(summary?.expires && !runs.length) && (
                <>
                  <a className="text-link" href="#guide">
                    Try guided demo <ChevronRight size={14} />
                  </a>
                  <CompareButton busy={!!summary?.busy} />
                </>
              )}
              {section === 'dashboard' && summary?.runs.some((r) => r.config.target === 'custom') && (
                <select
                  aria-label="Dashboard source"
                  value={scope}
                  onChange={(e) => setScope(e.target.value)}
                >
                  <option>Demo receivers</option>
                  <option>Custom endpoint</option>
                </select>
              )}
              {section === 'dashboard' && <Period value={period} change={change} />}
              {!['settings', 'endpoints'].includes(section) && (
                <button className="btn primary" onClick={() => start(true)} disabled={!summary}>
                  <Plus size={18} />
                  New simulation
                </button>
              )}
            </div>
          </div>
          {demo && (
            <div className="demo-info">
              <FlaskConical size={17} />
              <span>
                <b>Interactive sandbox</b> · Simulated HTTP in this tab. Reload to reset.
              </span>
              <a
                className="text-link"
                href={liveURL ? liveURL.replace(/\/$/, '') + '/#guide' : repository}
                target="_blank"
                rel="noreferrer"
              >
                {liveURL ? 'Try live HTTP ↗' : 'GitHub ↗'}
              </a>
            </div>
          )}
          {summary?.expires && (
            <div className="demo-info">
              <Radio size={17} />
              <span>
                <b>Live HTTP · PostgreSQL</b> · Test payments only.{' '}
                {summary.ephemeral
                  ? 'Export reports before leaving. Data resets on sleep, restart or after two hours.'
                  : 'Guest data expires at ' +
                    new Date(summary.expires).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) +
                    '.'}
              </span>
              <a className="text-link" href="#guide">
                Try live demo →
              </a>
            </div>
          )}
          {summary ? (
            content(summary)
          ) : (
            <section className="card">
              <Empty error={error} loading={!error} />
              {error && (
                <button className="btn" onClick={refresh}>
                  Retry
                </button>
              )}
            </section>
          )}
        </main>
      </div>
      {newRun && summary && (
        <Simulation
          close={() => {
            start(undefined)
            refresh()
          }}
          summary={summary}
          initial={newRun === true ? undefined : newRun}
        />
      )}
      {notifications && (
        <Dialog title="Notifications" close={() => notify(false)}>
          <div className="prose">
            {summary?.dead ? (
              <p>
                <a href="#dead" onClick={() => notify(false)}>
                  {summary.dead} {summary.dead === 1 ? 'event' : 'events'} in the dead letter queue →
                </a>
              </p>
            ) : (
              <p>The dead letter queue is clear.</p>
            )}
            {runs
              .filter((r) => r.verdict === 'Failed')
              .slice(0, 4)
              .map((r) => (
                <p key={r.id}>
                  <a href={'#run/' + r.id} onClick={() => notify(false)}>
                    {runId(r.id)} · {r.stats.issues} issues detected →
                  </a>
                </p>
              ))}
          </div>
        </Dialog>
      )}
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
