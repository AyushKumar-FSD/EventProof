import { defaults, scenarios, targets } from '../shared/model.js'
const string = { type: 'string' }
const int = (minimum: number, maximum: number) => ({ type: 'integer', minimum, maximum })
const config = {
  type: 'object',
  additionalProperties: false,
  properties: {
    scenario: { enum: Object.keys(scenarios) },
    target: { enum: Object.keys(targets) },
    authorized: { type: 'boolean' },
    amount: int(1, 1000000),
    count: int(1, 250),
    concurrency: int(1, 16),
    copies: int(2, 8),
    retries: int(0, 3),
    backoff: int(10, 2000),
    delay: int(10, 5000),
    injection: int(0, 100),
    policy: { enum: ['fixed', 'exponential'] },
  },
  example: defaults,
}
const query = (names: string[]) =>
  names.map((name) => ({
    required: names.length === 1 && name === 'run',
    in: 'query',
    name,
    schema: ['offset', 'run'].includes(name) ? { type: 'integer', minimum: 0 } : string,
  }))
const get = (summary: string, params: string[] = [], type = 'application/json') => ({
  get: {
    summary,
    parameters: query(params),
    responses: {
      200: {
        description: summary,
        content: { [type]: { schema: type === 'application/json' ? {} : string } },
      },
    },
  },
})
const post = (summary: string, status = 200, schema: object = config) => ({
  post: {
    summary,
    requestBody: { required: true, content: { 'application/json': { schema } } },
    responses: {
      [status]: { description: 'Execution details' },
      400: { description: 'Invalid input, unapproved destination or busy runner' },
    },
  },
})
const local = { ...config, properties: { ...config.properties, target: { enum: ['fixed', 'faulty'] } } }
const page = ['run', 'q', 'offset']
export const spec = {
  openapi: '3.1.0',
  info: {
    title: 'EventProof sandbox API',
    version: '2.0.0',
    description:
      'Private loopback API or isolated HTTPS guest sessions. Hosted clients first GET / and send their guest cookie and exact Origin on POST. Hosted limits are 20 payments, 4 parallel, 4 copies, 1500 ms delay and 500 ms base wait. Custom targets require configuration and authorized=true. Hosted custom targets require owner verification and allow one payment and at most two retries.',
  },
  paths: {
    '/api/summary': get('List runs and latest recovery summaries'),
    '/api/runs': post('Start a simulation', 202),
    '/api/compare': post('Run the same workload on both local receivers', 200, local),
    '/api/replay': post('Replay one event with the original ID', 200, {
      type: 'object',
      properties: { txId: string, eventId: string, authorized: { type: 'boolean' } },
      required: ['txId', 'eventId'],
    }),
    '/api/report': get('Export the original run and subsequent recoveries', ['run']),
    '/api/tx': get('Inspect a transaction by ID or list current transactions', [...page, 'id']),
    '/api/dead': get('List dead letters', page),
    '/api/log': get('List attempts', page),
    '/api/audit': get('List audit entries', page),
    '/api/findings': get('List grouped findings and sample evidence'),
    '/api/live': get('Live change stream', [], 'text/event-stream'),
    '/metrics': get('Prometheus gauges', [], 'text/plain'),
    '/api/benchmarks': get('Recorded benchmark trials and summaries'),
    '/api/jobs': {
      ...get('List background jobs or get a result by ID', ['id']),
      ...post('Queue a PostgreSQL-backed local demo workload', 202, local),
    },
  },
}
