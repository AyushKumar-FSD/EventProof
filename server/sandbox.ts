import { createHmac } from 'node:crypto'
import { isIPv4, isIP } from 'node:net'
import { request } from 'node:https'
import { readBody, type endpoint } from './webhook.js'

type Target = NonNullable<ReturnType<typeof endpoint>>
// Operator-supplied DNS name, approved public IPv4 address and exact paths only.
// The socket always connects to the pinned address. TLS authenticates the DNS name.
export function sandboxPolicy(target: Target, address: string) {
  const base = new URL(target.url)
  const [a, b, c] = address.split('.').map(Number)
  const special =
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  if (
    !isIPv4(address) ||
    special ||
    base.protocol !== 'https:' ||
    base.port ||
    isIP(base.hostname) ||
    !base.hostname.includes('.') ||
    base.hostname.includes(':') ||
    base.hostname.endsWith('.local') ||
    base.hostname.endsWith('.localhost')
  )
    throw new Error(
      'The hosted sandbox requires an HTTPS name on port 443 and an approved public IPv4 address.',
    )
  const proof = createHmac('sha256', target.key)
    .update(['EventProof public test receiver v1', target.url, target.verifyUrl ?? '', address].join('\n'))
    .digest('hex')
  return { proof, hostname: base.hostname }
}

export function verifiedSandbox(target: Target, address: string) {
  const { proof, hostname } = sandboxPolicy(target, address)
  let reset = 0,
    remaining = 0
  async function send(path: string, signal: AbortSignal, body?: string, headers?: Record<string, string>) {
    return new Promise<Response>((resolve, reject) => {
      const req = request(
        {
          hostname: address,
          servername: hostname,
          method: body ? 'POST' : 'GET',
          path,
          headers: { ...headers, host: hostname },
          signal,
          agent: false,
          maxHeaderSize: 8192,
        },
        async (res) => {
          try {
            const raw = await readBody(res)
            const status = res.statusCode!
            resolve(
              new Response([204, 205, 304].includes(status) ? null : raw, {
                status,
                headers: res.headers['retry-after']
                  ? { 'retry-after': res.headers['retry-after'] }
                  : undefined,
              }),
            )
          } catch (error) {
            reject(error)
          }
        },
      )
      req.on('error', reject)
      req.end(body)
    })
  }
  return {
    ...target,
    async deliver(url: string, body: string, headers: Record<string, string>, signal: AbortSignal) {
      if (url !== target.url && url !== target.verifyUrl) throw new Error('Unapproved destination.')
      if (Date.now() >= reset) {
        remaining = 30
        reset = Date.now() + 60000
      }
      if (--remaining < 0) return new Response(null, { status: 429, headers: { 'retry-after': '60' } })
      const check = await send('/.well-known/eventproof', signal)
      if (check.status !== 200 || (await check.text()).trim() !== proof)
        throw new Error('The sandbox owner has not opted in.')
      return send(new URL(url).pathname, signal, body, headers)
    },
  }
}
