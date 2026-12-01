import diagnosticsChannel from 'node:diagnostics_channel'
import { getTraceId } from '@defra/hapi-tracing'
import { config } from '../../../config.js'
import { log, LogCodes } from '../logging/log.js'

/**
 * The internal (CDP) services that receive the tracing header, by name, with
 * the config key holding each one's endpoint. Third-party services (AWS,
 * identity providers) are deliberately absent: the header is never sent to them.
 * To trace a new internal service, add it here.
 * @type {Readonly<Record<string, string>>}
 */
export const TRACED_ENDPOINT_CONFIG_KEYS = Object.freeze({
  'grants-config-broker': 'configBroker.baseUrl'
})

const UNDICI_REQUEST_CREATE = 'undici:request:create'
const HTTP_CLIENT_REQUEST_CREATED = 'http.client.request.created'
const ABSOLUTE_URL = /^https?:\/\//i

/** @type {{ header: string, tracedOrigins: Set<string> }} */
let settings = { header: '', tracedOrigins: new Set() }
let subscribed = false

/**
 * @param {unknown} value
 * @returns {string | null} The URL origin, or null when the value is not a URL
 */
const toOrigin = (value) => {
  const url = value instanceof URL ? value.href : value
  if (typeof url !== 'string' || !url) {
    return null
  }
  try {
    return new URL(url).origin
  } catch {
    return null
  }
}

/**
 * @returns {{ name: string, origin: string | null }[]} Each traced service with
 * the origin of its configured endpoint, or null when it has no URL configured
 */
const resolveTracedServices = () =>
  Object.entries(TRACED_ENDPOINT_CONFIG_KEYS).map(([name, key]) => ({
    name,
    origin: toOrigin(config.get(key))
  }))

/**
 * @param {string | null} origin
 * @returns {string | null} The trace id to send to this origin, if any
 */
const traceIdFor = (origin) => {
  if (!origin || !settings.header || !settings.tracedOrigins.has(origin)) {
    return null
  }
  return getTraceId() || null
}

/**
 * Handles requests made with global fetch / undici.
 * @param {{ request: { origin: string | URL, path: string, headers: unknown[], addHeader: (key: string, value: string) => void } }} message
 */
export const onUndiciRequestCreate = ({ request }) => {
  // A plain-HTTP request sent through a forward proxy carries the target as an absolute path.
  const target = typeof request.path === 'string' && ABSOLUTE_URL.test(request.path) ? request.path : request.origin
  const traceId = traceIdFor(toOrigin(target))
  if (!traceId) {
    return
  }

  const headerName = settings.header.toLowerCase()
  const headers = Array.isArray(request.headers) ? request.headers : []
  for (let i = 0; i < headers.length; i += 2) {
    if (String(headers[i]).toLowerCase() === headerName) {
      return
    }
  }
  request.addHeader(settings.header, traceId)
}

/**
 * Handles requests made with node:http / node:https (e.g. @hapi/wreck).
 * @param {{ request: import('node:http').ClientRequest }} message
 */
export const onHttpClientRequestCreated = ({ request }) => {
  if (request.headersSent) {
    return
  }
  const host = request.getHeader('host') ?? request.host
  const traceId = traceIdFor(toOrigin(`${request.protocol}//${host}`))
  if (!traceId || request.getHeader(settings.header) !== undefined) {
    return
  }
  request.setHeader(settings.header, traceId)
}

/**
 * Forwards the tracing header (by default `x-cdp-request-id`) of the current
 * request on every outgoing HTTP call to a configured internal service, made
 * with fetch/undici or node:http. Calls outside a request carry no header.
 * Logs the resolved allowlist. Safe to call more than once: it subscribes only
 * once and refreshes settings.
 */
export function setupOutboundRequestTracing() {
  const services = resolveTracedServices()
  settings = {
    header: config.get('tracing.header'),
    tracedOrigins: new Set(services.flatMap(({ origin }) => (origin ? [origin] : [])))
  }

  log(LogCodes.SYSTEM.OUTBOUND_TRACING_ALLOWLIST, {
    header: settings.header,
    traced: services.flatMap(({ name, origin }) => (origin ? [`${name} (${origin})`] : [])),
    notConfigured: services.flatMap(({ name, origin }) => (origin ? [] : [name]))
  })

  if (!subscribed) {
    diagnosticsChannel.subscribe(UNDICI_REQUEST_CREATE, onUndiciRequestCreate)
    diagnosticsChannel.subscribe(HTTP_CLIENT_REQUEST_CREATED, onHttpClientRequestCreated)
    subscribed = true
  }
}

/**
 * Removes the subscriptions. Used by tests.
 */
export function teardownOutboundRequestTracing() {
  if (subscribed) {
    diagnosticsChannel.unsubscribe(UNDICI_REQUEST_CREATE, onUndiciRequestCreate)
    diagnosticsChannel.unsubscribe(HTTP_CLIENT_REQUEST_CREATED, onHttpClientRequestCreated)
    subscribed = false
  }
}
