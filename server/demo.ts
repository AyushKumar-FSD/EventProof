import type { Config, Scenario } from '../shared/model.js'
import type { Engine } from './engine.js'

// Each tuple is a workload, never a measured outcome.
export const suite: [Scenario, number, Config['target']?, number?][] = [
  ['succeeded', 24],
  ['failed', 16],
  ['duplicate', 23, 'faulty'],
  ['retry', 18],
  ['pending', 20],
  ['reordered', 15, 'faulty'],
  ['succeeded', 50],
  ['refunded', 30],
  ['network', 16],
  ['cancelled', 10],
  ['concurrent', 9],
  ['timeout', 6],
  ['pending', 24],
  ['failed', 27],
  ['crash', 24, 'faulty'],
  ['invalid', 15],
  ['succeeded', 34],
  ['refunded', 26],
  ['refund', 14, 'faulty'],
  ['missing', 2],
  ['concurrent', 11, 'fixed'],
  ['reordered', 15, 'faulty'],
  ['delayed', 10],
  ['retry', 28, 'fixed', 50],
  ['duplicate', 16, 'faulty'],
]
export async function seed(engine: Engine) {
  for (const [scenario, count, target = 'fixed', injection = 100] of suite)
    await engine.start({ scenario, count, target, injection, concurrency: 8, delay: 100 }).done
}
