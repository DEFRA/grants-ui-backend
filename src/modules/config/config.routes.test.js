import Hapi from '@hapi/hapi'
import { latestDefinition, latestPhaseDefinition } from './config.routes.js'
import { resolveLatestVersion, resolveLatestPhase } from './config.service.js'

jest.mock('./config.service.js', () => ({ resolveLatestVersion: jest.fn(), resolveLatestPhase: jest.fn() }))

const createServer = (route) => {
  const server = Hapi.server()
  server.auth.scheme('test', () => ({ authenticate: (_request, h) => h.authenticated({ credentials: {} }) }))
  server.auth.strategy('bearer', 'test')
  server.route(route)
  return server
}

describe('latest grant definition route', () => {
  let server
  beforeEach(async () => {
    jest.clearAllMocks()
    server = createServer(latestDefinition)
  })
  test('returns the latest active definition', async () => {
    const definition = { grantCode: 'test-grant', major: 1, minor: 2, patch: 3, definition: { pages: [] } }
    resolveLatestVersion.mockResolvedValue(definition)
    const response = await server.inject('/definitions/test-grant')
    expect(response.statusCode).toBe(200)
    expect(response.result).toEqual(definition)
    expect(resolveLatestVersion).toHaveBeenCalledWith('test-grant', {})
    expect(latestDefinition.options.auth).toBe('bearer')
  })
  test('returns 404 if there is no active definition', async () => {
    resolveLatestVersion.mockResolvedValue(null)
    expect((await server.inject('/definitions/missing')).statusCode).toBe(404)
  })
  test('passes a given major to the resolver as a number', async () => {
    const definition = { grantCode: 'test-grant', major: 1, minor: 9, patch: 0, definition: { pages: [] } }
    resolveLatestVersion.mockResolvedValue(definition)
    const response = await server.inject('/definitions/test-grant?major=1')
    expect(response.statusCode).toBe(200)
    expect(response.result).toEqual(definition)
    expect(resolveLatestVersion).toHaveBeenCalledWith('test-grant', { major: 1 })
  })
  test('returns 404 if the major has no active definition', async () => {
    resolveLatestVersion.mockResolvedValue(null)
    expect((await server.inject('/definitions/test-grant?major=7')).statusCode).toBe(404)
    expect(resolveLatestVersion).toHaveBeenCalledWith('test-grant', { major: 7 })
  })
  test('rejects a major that is not a whole number', async () => {
    expect((await server.inject('/definitions/test-grant?major=1.5')).statusCode).toBe(400)
    expect((await server.inject('/definitions/test-grant?major=one')).statusCode).toBe(400)
    expect(resolveLatestVersion).not.toHaveBeenCalled()
  })
})

describe('latest grant phase definition route', () => {
  let server
  beforeEach(async () => {
    jest.clearAllMocks()
    server = createServer(latestPhaseDefinition)
  })
  test('returns the phase of the latest active definition', async () => {
    const phase = { grantCode: 'test-grant', phaseCode: 'phase-two', major: 1, minor: 2, patch: 3, definition: {} }
    resolveLatestPhase.mockResolvedValue(phase)
    const response = await server.inject('/definitions/test-grant/phase-two')
    expect(response.statusCode).toBe(200)
    expect(response.result).toEqual(phase)
    expect(resolveLatestPhase).toHaveBeenCalledWith('test-grant', 'phase-two', {})
    expect(latestPhaseDefinition.options.auth).toBe('bearer')
  })
  test('passes a given major to the resolver as a number', async () => {
    resolveLatestPhase.mockResolvedValue({ grantCode: 'test-grant', phaseCode: 'phase-two', major: 1 })
    expect((await server.inject('/definitions/test-grant/phase-two?major=1')).statusCode).toBe(200)
    expect(resolveLatestPhase).toHaveBeenCalledWith('test-grant', 'phase-two', { major: 1 })
  })
  test('returns 404 if the latest active definition has no such phase', async () => {
    resolveLatestPhase.mockResolvedValue(null)
    expect((await server.inject('/definitions/test-grant/missing')).statusCode).toBe(404)
  })
  test('rejects a major that is not a whole number', async () => {
    expect((await server.inject('/definitions/test-grant/phase-two?major=one')).statusCode).toBe(400)
    expect(resolveLatestPhase).not.toHaveBeenCalled()
  })
})
