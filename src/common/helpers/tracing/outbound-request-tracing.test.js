jest.mock('../logging/log.js', () => {
  const actual = jest.requireActual('../logging/log.js')
  return { ...actual, log: jest.fn() }
})

import http from 'node:http'
import diagnosticsChannel from 'node:diagnostics_channel'
import Hapi from '@hapi/hapi'
import Wreck from '@hapi/wreck'
import { tracing } from '@defra/hapi-tracing'
import { config } from '../../../config.js'
import { log, LogCodes } from '../logging/log.js'
import {
  onUndiciRequestCreate,
  setupOutboundRequestTracing,
  teardownOutboundRequestTracing
} from './outbound-request-tracing.js'

const TRACING_HEADER = 'x-cdp-request-id'

/**
 * Starts an HTTP server that records the tracing header of every request, keyed by path.
 * @param {number} [delayMs]
 */
const startRecordingServer = async (delayMs = 0) => {
  const received = new Map()
  let connections = 0
  const server = http.createServer((req, res) => {
    received.set(String(req.url), req.headers[TRACING_HEADER])
    setTimeout(() => res.end('ok'), delayMs)
  })
  server.on('connection', () => {
    connections++
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    url: `http://127.0.0.1:${port}`,
    received,
    connections: () => connections,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections()
        server.close(resolve)
      })
  }
}

describe('outbound request tracing', () => {
  let internal
  let thirdParty
  let server
  let keepAliveAgent
  let routeAction
  let brokerUrl

  beforeEach(async () => {
    internal = await startRecordingServer(20)
    thirdParty = await startRecordingServer()
    keepAliveAgent = new http.Agent({ keepAlive: true, maxSockets: 1 })
    brokerUrl = `${internal.url}/broker`

    const originalGet = config.get.bind(config)
    jest.spyOn(config, 'get').mockImplementation((key) => {
      if (key === 'configBroker.baseUrl') {
        return brokerUrl
      }
      return originalGet(key)
    })
    setupOutboundRequestTracing()

    server = Hapi.server()
    await server.register({ plugin: tracing.plugin, options: { tracingHeader: TRACING_HEADER } })
    server.route({
      method: 'GET',
      path: '/test',
      handler: async (request) => {
        await routeAction(request)
        return 'done'
      }
    })
  })

  afterEach(async () => {
    teardownOutboundRequestTracing()
    jest.restoreAllMocks()
    keepAliveAgent.destroy()
    await server.stop()
    await internal.close()
    await thirdParty.close()
  })

  const injectWithTraceId = (traceId) =>
    server.inject({ method: 'GET', url: '/test', headers: traceId ? { [TRACING_HEADER]: traceId } : {} })

  test('forwards the header to an internal service with fetch and Wreck', async () => {
    routeAction = async () => {
      await (await fetch(`${internal.url}/fetch`)).text()
      await Wreck.get(`${internal.url}/wreck`)
    }

    const res = await injectWithTraceId('trace-1')

    expect(res.statusCode).toBe(200)
    expect(internal.received.get('/fetch')).toBe('trace-1')
    expect(internal.received.get('/wreck')).toBe('trace-1')
  })

  test('does not send the header to a third-party service', async () => {
    routeAction = async () => {
      await (await fetch(`${thirdParty.url}/fetch`)).text()
      await Wreck.get(`${thirdParty.url}/wreck`)
    }

    await injectWithTraceId('trace-1')

    expect(thirdParty.received.has('/fetch')).toBe(true)
    expect(thirdParty.received.get('/fetch')).toBeUndefined()
    expect(thirdParty.received.has('/wreck')).toBe(true)
    expect(thirdParty.received.get('/wreck')).toBeUndefined()
  })

  test('does not send the header when the inbound request has none', async () => {
    routeAction = async () => {
      await (await fetch(`${internal.url}/fetch`)).text()
      await Wreck.get(`${internal.url}/wreck`)
    }

    await injectWithTraceId(undefined)

    expect(internal.received.get('/fetch')).toBeUndefined()
    expect(internal.received.get('/wreck')).toBeUndefined()
  })

  test('does not send the header outside a request', async () => {
    await (await fetch(`${internal.url}/fetch`)).text()
    await Wreck.get(`${internal.url}/wreck`)

    expect(internal.received.has('/fetch')).toBe(true)
    expect(internal.received.get('/fetch')).toBeUndefined()
    expect(internal.received.get('/wreck')).toBeUndefined()
  })

  test('does not overwrite or duplicate a header the caller set', async () => {
    routeAction = async () => {
      await (await fetch(`${internal.url}/fetch`, { headers: { [TRACING_HEADER]: 'caller' } })).text()
      await Wreck.get(`${internal.url}/wreck`, { headers: { [TRACING_HEADER]: 'caller' } })
    }

    await injectWithTraceId('trace-1')

    expect(internal.received.get('/fetch')).toBe('caller')
    expect(internal.received.get('/wreck')).toBe('caller')
  })

  test('adds the header to a proxied request whose path is an absolute internal URL', async () => {
    const fakeRequest = {
      origin: 'http://proxy.example:3128',
      path: `${internal.url}/broker/api`,
      headers: ['accept', 'application/json'],
      addHeader: jest.fn()
    }
    routeAction = async () => onUndiciRequestCreate({ request: fakeRequest })

    await injectWithTraceId('trace-1')

    expect(fakeRequest.addHeader).toHaveBeenCalledWith(TRACING_HEADER, 'trace-1')
  })

  test('logs the resolved allowlist once: each traced service with its origin', () => {
    log.mockClear()

    setupOutboundRequestTracing()

    expect(log).toHaveBeenCalledTimes(1)
    expect(log).toHaveBeenCalledWith(LogCodes.SYSTEM.OUTBOUND_TRACING_ALLOWLIST, {
      header: TRACING_HEADER,
      traced: [`grants-config-broker (${internal.url})`],
      notConfigured: []
    })
  })

  test.each([
    ['an empty string', ''],
    ['a non-string value', { href: 'http://127.0.0.1' }]
  ])('logs a named service with no URL configured (%s), and sends it no header', async (_case, value) => {
    brokerUrl = value
    log.mockClear()

    setupOutboundRequestTracing()
    routeAction = async () => {
      await (await fetch(`${internal.url}/fetch`)).text()
      await Wreck.get(`${internal.url}/wreck`)
    }
    await injectWithTraceId('trace-1')

    expect(log).toHaveBeenCalledWith(LogCodes.SYSTEM.OUTBOUND_TRACING_ALLOWLIST, {
      header: TRACING_HEADER,
      traced: [],
      notConfigured: ['grants-config-broker']
    })
    expect(internal.received.has('/fetch')).toBe(true)
    expect(internal.received.get('/fetch')).toBeUndefined()
    expect(internal.received.get('/wreck')).toBeUndefined()
  })

  test('subscribes only once when set up twice', () => {
    const subscribe = jest.spyOn(diagnosticsChannel, 'subscribe')

    setupOutboundRequestTracing()

    expect(subscribe).not.toHaveBeenCalled()
  })

  test('keeps each request ID separate across concurrent requests on reused connections', async () => {
    let arrived = 0
    let releaseBarrier = () => {}
    const barrier = new Promise((resolve) => {
      releaseBarrier = resolve
    })

    routeAction = async (request) => {
      const traceId = request.headers[TRACING_HEADER]
      arrived++
      if (arrived === 2) {
        releaseBarrier()
      }
      await barrier
      await Promise.all(
        [1, 2].flatMap((n) => [
          fetch(`${internal.url}/${traceId}/fetch-${n}`).then((res) => res.text()),
          Wreck.get(`${internal.url}/${traceId}/wreck-${n}`, { agent: keepAliveAgent })
        ])
      )
    }

    const [resA, resB] = await Promise.all([injectWithTraceId('trace-a'), injectWithTraceId('trace-b')])

    expect(resA.statusCode).toBe(200)
    expect(resB.statusCode).toBe(200)
    expect(internal.received.size).toBe(8)
    for (const [path, header] of internal.received) {
      expect(header).toBe(path.split('/')[1])
    }
    expect(internal.connections()).toBeLessThan(internal.received.size)
  })
})
