export type Demo = {
  request(path: string, body?: unknown): Promise<unknown>
  subscribe(refresh: () => void): () => void
}
export let demo: Demo | undefined
export function useBrowserDemo(adapter: Demo) {
  demo = adapter
}

export const repository = 'https://github.com/AyushKumar-FSD/EventProof'
export async function downloadReport(id: number) {
  if (!demo) return
  const report = await demo.request('report?run=' + id)
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }))
  const a = document.createElement('a')
  a.download = 'eventproof-demo-' + id + '.json'
  a.href = url
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
