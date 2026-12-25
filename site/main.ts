import { useBrowserDemo } from '../web/platform.js'

try {
  const { createDemo } = await import('./demo.js')
  useBrowserDemo(await createDemo())
  await import('../web/main.js')
} catch (error) {
  console.error(error)
  document.getElementById('root')!.textContent =
    'The sandbox could not start. Reload in a recent browser with WebAssembly enabled.'
}
