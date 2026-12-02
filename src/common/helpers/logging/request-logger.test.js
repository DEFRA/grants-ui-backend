import { Writable } from 'node:stream'
import Hapi from '@hapi/hapi'

const TRACING_HEADER = 'x-cdp-request-id'
// Mirrors the production default of log.redact, which keeps request headers other than credentials.
const PRODUCTION_REDACT = ['req.headers.authorization', 'req.headers.cookie', 'res.headers']

describe('requestLogger request ID logging', () => {
  const originalEnv = { ...process.env }
  let server
  let lines

  beforeEach(async () => {
    process.env.LOG_ENABLED = 'true'
    process.env.LOG_LEVEL = 'info'
    process.env.LOG_FORMAT = 'ecs'
    const { requestLogger } = await import('./request-logger.js')
    // Imported after the module reset so the logger mixin and the plugin share one trace store.
    const { tracing } = await import('@defra/hapi-tracing')

    lines = []
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        lines.push(
          ...chunk
            .toString()
            .split('\n')
            .filter(Boolean)
            .map((line) => JSON.parse(line))
        )
        callback()
      }
    })

    server = Hapi.server()
    await server.register([
      {
        plugin: requestLogger.plugin,
        options: { ...requestLogger.options, redact: { paths: PRODUCTION_REDACT, remove: true }, stream }
      },
      { plugin: tracing.plugin, options: { tracingHeader: TRACING_HEADER } }
    ])
    server.route({
      method: 'GET',
      path: '/test',
      handler: (request) => {
        request.logger.info('in handler')
        return 'ok'
      }
    })
    await server.initialize()
  })

  afterEach(async () => {
    await server.stop()
    process.env = { ...originalEnv }
  })

  const findLine = (prefix) =>
    lines.find((line) =>
      String(line.message ?? line.msg)
        .toLowerCase()
        .startsWith(prefix)
    )

  const waitForCompletionLine = async () => {
    for (let attempt = 0; attempt < 50; attempt++) {
      // hapi-pino's completion log is the one reporting the response and its timing.
      const line = lines.find((entry) => entry.res && entry.responseTime !== undefined)
      if (line) {
        return line
      }
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    throw new Error(`No completion log: ${JSON.stringify(lines)}`)
  }

  test('the completion log and request-scoped logs carry the request ID', async () => {
    await server.inject({ method: 'GET', url: '/test', headers: { [TRACING_HEADER]: 'trace-123' } })

    const completion = await waitForCompletionLine()
    expect(completion.req.headers[TRACING_HEADER]).toBe('trace-123')

    const handlerLine = findLine('in handler')
    expect(handlerLine.trace.id).toBe('trace-123')
    expect(handlerLine.req.headers[TRACING_HEADER]).toBe('trace-123')
  })

  test('logs carry no request ID when the inbound request has none', async () => {
    await server.inject({ method: 'GET', url: '/test' })

    const completion = await waitForCompletionLine()
    expect(completion.req).toBeDefined()
    expect(completion.req.headers[TRACING_HEADER]).toBeUndefined()
    expect(completion.trace).toBeUndefined()
  })
})
