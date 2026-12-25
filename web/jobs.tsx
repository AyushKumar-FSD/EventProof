import { useState, useEffect } from 'react'
import { defaults, scenarios, targets, type Config } from '../shared/model.js'
import { api, useData, stamp, Empty } from './ui.js'
type Job = { id: string; created: string; status: string; worker: string; tries: number; config: Config }
export function Jobs({ hosted = false }: { hosted?: boolean }) {
  const [v, tick] = useState(0)
  const [config, set] = useState({ ...defaults, target: 'fixed' } as Config)
  const [message, notify] = useState('')
  const { value, error } = useData<Job[]>('jobs', v)
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 2500)
    return () => clearInterval(timer)
  }, [])
  return (
    <section className="card records">
      <div className="section-head">
        <h2>Demo workloads</h2>
        <small>PostgreSQL queue · 100 most recent jobs</small>
      </div>
      <form
        className="actions filters"
        onSubmit={async (e) => {
          e.preventDefault()
          try {
            const job = await api<Job>('jobs', config)
            notify('Queued ' + job.id)
            tick((n) => n + 1)
          } catch (err) {
            notify((err as Error).message)
          }
        }}
      >
        <select
          aria-label="Scenario"
          value={config.scenario}
          onChange={(e) => set({ ...config, scenario: e.target.value as Config['scenario'] })}
        >
          {Object.entries(scenarios).map(([key, s]) => (
            <option key={key} value={key}>
              {s[0]}
            </option>
          ))}
        </select>
        <select
          aria-label="Receiver"
          value={config.target}
          onChange={(e) => set({ ...config, target: e.target.value as Config['target'] })}
        >
          <option value="fixed">Corrected backend</option>
          <option value="faulty">Faulty backend</option>
        </select>
        <label>
          Payments{' '}
          <input
            type="number"
            min={1}
            max={hosted ? 20 : 250}
            required
            value={config.count || ''}
            onChange={(e) => set({ ...config, count: +e.target.value })}
          />
        </label>
        <button className="btn primary">Queue job</button>
      </form>
      {message && (
        <p role="status" className="note">
          {message}
        </p>
      )}
      {value?.length ? (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                {['Created', 'Scenario', 'Receiver', 'Payments', 'Worker', 'Status', 'Claims', 'Result'].map(
                  (t) => (
                    <th key={t}>{t}</th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {value.map((j) => (
                <tr key={j.id}>
                  <td>{stamp(Date.parse(j.created))}</td>
                  <td>{scenarios[j.config.scenario][0]}</td>
                  <td>{targets[j.config.target]}</td>
                  <td>{j.config.count}</td>
                  <td>{j.worker ?? '—'}</td>
                  <td>{j.status}</td>
                  <td>{j.tries}</td>
                  <td>
                    <a className="text-link" href={'/api/jobs?id=' + j.id} download={j.id + '.json'}>
                      JSON
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty error={error} loading={!value && !error}>
          No queued workloads.
        </Empty>
      )}
    </section>
  )
}
