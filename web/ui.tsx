import { demo } from './platform.js'
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  ArrowDownUp,
  ArrowLeft,
  ArrowRight,
  CheckCheck,
  CircleCheck,
  CircleDashed,
  CircleOff,
  CircleX,
  Clock3,
  Copy,
  CloudOff,
  CreditCard,
  History,
  Hourglass,
  Layers,
  LoaderCircle,
  RadioTower,
  RefreshCw,
  Search,
  ServerCrash,
  ShieldX,
  TriangleAlert,
  Undo2,
  X,
  Zap,
} from 'lucide-react'
import type { Page, Scenario, State } from '../shared/model.js'
import { scenarios, ratio } from '../shared/model.js'

export const runId = (id: number) => 'RUN-' + String(id).padStart(4, '0')
export const num = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 })
export const pct = (n: number, d: number) => (d ? num(ratio(n, d)!) + '%' : '—')
export const ms = (n?: number | null) => (n == null ? '—' : num(n) + ' ms')
export const duration = (n: number) => (n >= 1000 ? num(n / 1000) + ' s' : ms(n))
export const relative = (at: number) => {
  const seconds = Math.max(0, Math.floor((Date.now() - at) / 1000))
  return seconds < 10
    ? 'Just now'
    : seconds < 60
      ? seconds + 's ago'
      : seconds < 3600
        ? Math.floor(seconds / 60) + 'm ago'
        : seconds < 86400
          ? Math.floor(seconds / 3600) + 'h ago'
          : Math.floor(seconds / 86400) + 'd ago'
}
export const stamp = (t: number) => new Date(t).toLocaleString()
export const clock = (t: number) =>
  new Date(t).toLocaleTimeString('en-GB', { hour12: false }) + '.' + String(t % 1000).padStart(3, '0')
export const stateLabels: Record<State, string> = {
  succeeded: 'Successful',
  failed: 'Failed',
  pending: 'Pending',
  refunded: 'Refunded',
  cancelled: 'Cancelled',
}
export const stateColors: Record<State, string> = {
  succeeded: '#16b884',
  failed: '#f45760',
  pending: '#ffac33',
  refunded: '#8b72f6',
  cancelled: '#a2aab9',
}

export async function api<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  if (demo && path !== 'benchmarks') return (await demo.request(path, body)) as T
  const res = await fetch(demo ? './benchmark-results.json' : '/api/' + path, {
    signal,
    ...(body
      ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      : {}),
  })
  const data = await res.json()
  if (!res.ok) throw new Error(data.error || 'Request failed.')
  return data
}
export function useData<T>(url: string, version: number) {
  const [state, set] = useState<{ value?: T; error?: string; path?: string; version?: number }>({})
  useEffect(() => {
    const controller = new AbortController()
    api<T>(url, undefined, controller.signal)
      .then((value) => set({ value, path: url, version }))
      .catch((e) => {
        if (!controller.signal.aborted) set({ error: e.message, path: url, version })
      })
    return () => controller.abort()
  }, [url, version])
  return state.path === url ? state : {}
}

export function Empty({
  error,
  loading,
  children,
}: {
  error?: string
  loading?: boolean
  children?: ReactNode
}) {
  return (
    <div className="empty" role="status">
      {error ? <TriangleAlert /> : loading ? <LoaderCircle className="spin" /> : <Layers />}
      {error || (loading ? 'Loading…' : children || 'No results found.')}
    </div>
  )
}
export function Badge({ value }: { value: string }) {
  const color = ['Passed', 'succeeded', 'Accepted', 'Delivered'].includes(value)
    ? 'green'
    : ['Failed', 'failed', 'Interrupted', 'Rejected'].includes(value)
      ? 'red'
      : ['Running', 'pending', 'Retrying'].includes(value)
        ? 'amber'
        : value === 'refunded'
          ? 'violet'
          : 'gray'
  return (
    <span className={'badge ' + color}>
      <i />
      {stateLabels[value as State] ?? value}
    </span>
  )
}
const icons = {
  partialFailure: ServerCrash,
  distinct: Copy,
  earlyRefund: ArrowDownUp,
  partial: Undo2,
  rollback: History,
  stuck: Hourglass,
  refundRace: Zap,
  lostAck: CloudOff,
  rateLimit: Clock3,
  claimCrash: ServerCrash,
  duplicate: Copy,
  delayed: Clock3,
  reordered: ArrowDownUp,
  retry: RefreshCw,
  concurrent: Zap,
  invalid: ShieldX,
  crash: ServerCrash,
  refund: Undo2,
  timeout: Hourglass,
  network: RadioTower,
  missing: History,
  outage: CloudOff,
  succeeded: CircleCheck,
  pending: CircleDashed,
  failed: CircleX,
  cancelled: CircleOff,
  refunded: CreditCard,
}
const hues = {
  partialFailure: 'red',
  distinct: 'violet',
  earlyRefund: 'blue',
  partial: 'violet',
  rollback: 'red',
  stuck: 'amber',
  refundRace: 'orange',
  lostAck: 'red',
  rateLimit: 'amber',
  claimCrash: 'red',
  duplicate: 'violet',
  delayed: 'amber',
  reordered: 'blue',
  retry: 'green',
  concurrent: 'orange',
  invalid: 'red',
  crash: 'red',
  refund: 'violet',
  timeout: 'amber',
  network: 'blue',
  missing: 'red',
  outage: 'red',
  succeeded: 'green',
  pending: 'amber',
  failed: 'red',
  cancelled: 'gray',
  refunded: 'violet',
}
export function ScenarioName({ name }: { name: Scenario }) {
  const Icon = icons[name]
  return (
    <span className="scenario">
      <span className={'tile ' + hues[name]}>
        <Icon size={16} />
      </span>
      {scenarios[name][0]}
    </span>
  )
}
export function CopyId({ value }: { value: string }) {
  const [copied, set] = useState(false)
  return (
    <button
      className="copy"
      title={'Copy ' + value}
      onClick={async () => {
        await navigator.clipboard.writeText(value)
        set(true)
        setTimeout(() => set(false), 1400)
      }}
    >
      {value}
      {copied ? <CheckCheck size={14} /> : <Copy size={14} />}
    </button>
  )
}
export function Dialog({
  title,
  close,
  children,
  wide = false,
}: {
  title: string
  close: () => void
  children: ReactNode
  wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current!
    d.showModal()
    return () => d.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className={wide ? 'wide' : ''}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <div>
        <div className="dialog-top">
          <h2>{title}</h2>
          <button className="icon" aria-label="Close" onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  )
}
export function SearchBox({
  value,
  set,
  placeholder,
}: {
  value: string
  set: (v: string) => void
  placeholder: string
}) {
  return (
    <label className="search">
      <Search size={16} />
      <input
        aria-label={placeholder}
        placeholder={placeholder}
        value={value}
        onChange={(e) => set(e.target.value)}
      />
    </label>
  )
}
export function Pages({
  offset,
  total,
  onPage,
}: {
  offset: number
  total: number
  onPage: (n: number) => void
}) {
  return total <= 20 ? null : (
    <div className="pager">
      <span>
        {offset + 1}–{Math.min(offset + 20, total)} of {num(total)}
      </span>
      <button
        className="icon"
        disabled={!offset}
        onClick={() => onPage(offset - 20)}
        aria-label="Previous page"
      >
        <ArrowLeft />
      </button>
      <button
        className="icon"
        disabled={offset + 20 >= total}
        onClick={() => onPage(offset + 20)}
        aria-label="Next page"
      >
        <ArrowRight />
      </button>
    </div>
  )
}
export function Records<T>({
  title,
  table,
  version,
  placeholder,
  render,
  run = 0,
  filter = '',
}: {
  title: string
  table: string
  version: number
  placeholder: string
  render: (rows: T[]) => ReactNode
  run?: number
  filter?: string
}) {
  const [q, search] = useState(filter)
  const [offset, page] = useState(0)
  const { value, error } = useData<Page<T>>(
    table + '?run=' + run + '&offset=' + offset + '&q=' + encodeURIComponent(q),
    version,
  )
  useEffect(() => {
    if (offset && value && offset >= value.total) page(0)
  }, [offset, value])
  return (
    <section className="card records">
      <div className="section-head">
        <h2>
          {title}
          {value && <small>{num(value.total)}</small>}
        </h2>
        <SearchBox
          value={q}
          set={(v) => {
            page(0)
            search(v)
          }}
          placeholder={placeholder}
        />
      </div>
      {value?.rows.length ? (
        <>
          <div className="scroll">{render(value.rows)}</div>
          <Pages offset={offset} total={value.total} onPage={page} />
        </>
      ) : (
        <Empty error={error} loading={!value}>
          {q
            ? 'No matching records.'
            : table === 'dead'
              ? 'The dead letter queue is empty.'
              : 'No records yet. Start a simulation to collect events.'}
        </Empty>
      )}
    </section>
  )
}
