import Hapi from '@hapi/hapi'
import { stateDelete, statePatch, stateRetrieve, stateSave, stateWithDefinition } from './state.routes.js'
import { logIfApproachingPayloadLimit } from '~/src/common/helpers/logging/log-if-approaching-payload-limit.js'
import { log, LogCodes } from '~/src/common/helpers/logging/log.js'
import { enforceApplicationLock, extractLockKeys } from './lock-enforcement.js'
import {
  saveApplicationState,
  getApplicationState,
  deleteApplicationState,
  patchApplicationState,
  getStateWithFormDefinition
} from './state.service.js'

jest.mock('./state.service.js', () => ({
  saveApplicationState: jest.fn(),
  getApplicationState: jest.fn(),
  deleteApplicationState: jest.fn(),
  patchApplicationState: jest.fn(),
  getStateWithFormDefinition: jest.fn()
}))

jest.mock('./lock-enforcement.js', () => ({
  enforceApplicationLock: jest.fn(),
  extractLockKeys: jest.fn()
}))

jest.mock('~/src/common/helpers/logging/log-if-approaching-payload-limit.js', () => ({
  logIfApproachingPayloadLimit: jest.fn()
}))
jest.mock('~/src/common/helpers/logging/log.js', () => {
  const { LogCodes } = jest.requireActual('~/src/common/helpers/logging/log-codes.js')
  return { log: jest.fn(), LogCodes }
})

describe('State', () => {
  const defaultQuery = {
    sbi: 'business123',
    grantCode: 'grant123',
    grantVersion: '1.0.0'
  }

  let mockServer
  let mockRequest
  let mockH

  beforeEach(() => {
    jest.clearAllMocks()

    mockServer = {
      logger: {
        error: jest.fn(),
        info: jest.fn(),
        warn: jest.fn()
      }
    }

    mockH = {
      response: jest.fn().mockReturnThis(),
      code: jest.fn().mockReturnThis()
    }

    mockRequest = {
      server: mockServer,
      query: {}
    }
  })

  describe('state routes lock enforcement', () => {
    test('stateSave route is protected by application lock', () => {
      expect(stateSave.options.pre).toBeDefined()
      expect(stateSave.options.pre[0].method).toBe(enforceApplicationLock)
    })

    test('stateRetrieve route is protected by application lock', () => {
      expect(stateRetrieve.options.pre[0].method).toBe(enforceApplicationLock)
    })

    test('stateDelete route is protected by application lock', () => {
      expect(stateDelete.options.pre[0].method).toBe(enforceApplicationLock)
    })

    test('statePatch route is protected by application lock', () => {
      expect(statePatch.options.pre[0].method).toBe(enforceApplicationLock)
    })

    test('stateWithDefinition route does NOT use the lock pre-handler (lock is acquired in-handler after the version is resolved)', () => {
      expect(stateWithDefinition.options.pre).toBeUndefined()
    })
  })

  describe('stateWithDefinition', () => {
    const defaultPayload = { sbi: 'business123', grantCode: 'grant123', includeDefinition: true }
    const lockKeys = { ownerId: 'user-1', sbi: 'business123', grantCode: 'grant123', grantVersion: '1.0.0' }

    test('should return 200 with { definition, state } when a definition is found', async () => {
      mockRequest.payload = defaultPayload
      extractLockKeys.mockReturnValue(lockKeys)
      const result = { definition: { grantCode: 'grant123', major: 1, minor: 2, patch: 0 }, state: { _id: 's1' } }
      getStateWithFormDefinition.mockResolvedValue(result)

      await stateWithDefinition.handler(mockRequest, mockH)

      // grantVersion is resolved by the orchestrator, so the handler tolerates a
      // missing version claim on the token.
      expect(extractLockKeys).toHaveBeenCalledWith(mockRequest, { requireGrantVersion: false })
      expect(getStateWithFormDefinition).toHaveBeenCalledWith({
        sbi: 'business123',
        grantCode: 'grant123',
        ownerId: 'user-1',
        includeDefinition: true
      })
      expect(mockH.response).toHaveBeenCalledWith(result)
      expect(mockH.code).toHaveBeenCalledWith(200)
    })

    test('should forward includeDefinition: false for state-only reads', async () => {
      mockRequest.payload = { sbi: 'business123', grantCode: 'grant123', includeDefinition: false }
      extractLockKeys.mockReturnValue(lockKeys)
      const result = { state: { _id: 's1', grantVersion: '1.3.0' }, upgraded: false }
      getStateWithFormDefinition.mockResolvedValue(result)

      await stateWithDefinition.handler(mockRequest, mockH)

      expect(getStateWithFormDefinition).toHaveBeenCalledWith({
        sbi: 'business123',
        grantCode: 'grant123',
        ownerId: 'user-1',
        includeDefinition: false
      })
      expect(mockH.response).toHaveBeenCalledWith(result)
      expect(mockH.code).toHaveBeenCalledWith(200)
    })

    test('should return 200 with state: null when no state exists yet', async () => {
      mockRequest.payload = defaultPayload
      extractLockKeys.mockReturnValue(lockKeys)
      const result = { definition: { grantCode: 'grant123', major: 1, minor: 0, patch: 0 }, state: null }
      getStateWithFormDefinition.mockResolvedValue(result)

      await stateWithDefinition.handler(mockRequest, mockH)

      expect(mockH.response).toHaveBeenCalledWith(result)
      expect(mockH.code).toHaveBeenCalledWith(200)
    })

    test('should return 404 when no form definition is found', async () => {
      mockRequest.payload = defaultPayload
      extractLockKeys.mockReturnValue(lockKeys)
      getStateWithFormDefinition.mockResolvedValue(null)

      await stateWithDefinition.handler(mockRequest, mockH)

      expect(mockH.response).toHaveBeenCalledWith({ error: 'Form definition not found' })
      expect(mockH.code).toHaveBeenCalledWith(404)
    })

    test('should handle errors and return 500', async () => {
      mockRequest.payload = defaultPayload
      extractLockKeys.mockReturnValue(lockKeys)
      getStateWithFormDefinition.mockRejectedValue(new Error('boom'))

      await stateWithDefinition.handler(mockRequest, mockH)

      expect(mockH.response).toHaveBeenCalledWith({ error: 'Failed to retrieve state with form definition' })
      expect(mockH.code).toHaveBeenCalledWith(500)
    })

    test('should re-throw Boom errors (e.g. 423 Locked) so Hapi maps them', async () => {
      mockRequest.payload = defaultPayload
      extractLockKeys.mockReturnValue(lockKeys)
      const lockedError = Object.assign(new Error('locked'), {
        isBoom: true,
        output: { statusCode: 423 }
      })
      getStateWithFormDefinition.mockRejectedValue(lockedError)

      await expect(stateWithDefinition.handler(mockRequest, mockH)).rejects.toBe(lockedError)
      expect(mockH.code).not.toHaveBeenCalledWith(500)
    })

    test('should validate payload and throw error for invalid data', () => {
      const invalidPayload = { grantCode: 'grant123' }
      const mockValidationRequest = { server: mockServer, payload: invalidPayload }

      const mockError = new Error('Validation error')
      mockError.name = 'ValidationError'
      mockError.code = 400
      mockError.reason = 'Some reason'

      expect(() => stateWithDefinition.options.validate.failAction(mockValidationRequest, mockH, mockError)).toThrow(
        'Validation error'
      )
      expect(log).toHaveBeenCalledWith(
        LogCodes.STATE.STATE_WITH_DEFINITION_FAILED,
        expect.objectContaining({
          sbi: invalidPayload.sbi,
          grantCode: invalidPayload.grantCode,
          errorName: mockError.name,
          errorMessage: `POST /state/with-definition, validation failed: ${mockError.message}`,
          errorReason: mockError.reason,
          errorCode: mockError.code,
          isMongoError: false,
          stack: expect.stringContaining('ValidationError: Validation error')
        })
      )
    })
  })

  describe('statePatch', () => {
    const defaultParams = {
      sbi: 'business123',
      grantCode: 'grant123',
      grantVersion: '1.0.0'
    }

    test('should patch applicationStatus and return 200', async () => {
      mockRequest.params = defaultParams
      mockRequest.payload = { state: { applicationStatus: 'IN_PROGRESS' } }
      patchApplicationState.mockResolvedValue({ _id: 'some-id', state: { applicationStatus: 'IN_PROGRESS' } })

      await statePatch.handler(mockRequest, mockH)

      expect(patchApplicationState).toHaveBeenCalledWith({ ...defaultParams, applicationStatus: 'IN_PROGRESS' })
      expect(mockH.response).toHaveBeenCalledWith({ success: true, patched: true })
      expect(mockH.code).toHaveBeenCalledWith(200)
    })

    test('passes applicationRef from the payload through to the service', async () => {
      mockRequest.params = defaultParams
      mockRequest.payload = { applicationRef: 'REF-B', state: { applicationStatus: 'SUBMITTED' } }
      patchApplicationState.mockResolvedValue({ _id: 'some-id' })

      await statePatch.handler(mockRequest, mockH)

      expect(patchApplicationState).toHaveBeenCalledWith({
        ...defaultParams,
        applicationStatus: 'SUBMITTED',
        applicationRef: 'REF-B'
      })
      expect(mockH.code).toHaveBeenCalledWith(200)
    })

    test('should return 404 when no document is found to patch', async () => {
      mockRequest.params = defaultParams
      mockRequest.payload = { state: { applicationStatus: 'IN_PROGRESS' } }
      patchApplicationState.mockResolvedValue(null)

      await statePatch.handler(mockRequest, mockH)

      expect(mockH.response).toHaveBeenCalledWith({ error: 'State not found' })
      expect(mockH.code).toHaveBeenCalledWith(404)
    })

    test('rethrows Boom errors (e.g. 400 for a missing applicationRef) instead of masking them as 500', async () => {
      mockRequest.params = defaultParams
      mockRequest.payload = { state: { applicationStatus: 'SUBMITTED' } }
      const boomError = Object.assign(new Error('Missing ref'), { isBoom: true })
      patchApplicationState.mockRejectedValue(boomError)

      await expect(statePatch.handler(mockRequest, mockH)).rejects.toBe(boomError)
      expect(mockH.code).not.toHaveBeenCalledWith(500)
    })

    test('should handle database errors and return 500', async () => {
      mockRequest.params = defaultParams
      mockRequest.payload = { state: { applicationStatus: 'IN_PROGRESS' } }

      const dbError = new Error('Database error')
      dbError.name = 'MongoError'
      dbError.code = 500
      dbError.reason = 'Some reason'
      patchApplicationState.mockRejectedValue(dbError)

      await statePatch.handler(mockRequest, mockH)

      expect(mockH.response).toHaveBeenCalledWith({ error: 'Failed to patch application state' })
      expect(mockH.code).toHaveBeenCalledWith(500)
    })

    test('should validate params and throw error for invalid data', () => {
      const invalidParams = { grantCode: 'grant123' }

      const mockValidationRequest = {
        server: mockServer,
        params: invalidParams
      }

      const mockError = new Error('Validation error')
      mockError.name = 'ValidationError'
      mockError.code = 400
      mockError.reason = 'Some reason'

      expect(() => statePatch.options.validate.failAction(mockValidationRequest, mockH, mockError)).toThrow(
        'Validation error'
      )
      expect(log).toHaveBeenCalledWith(
        LogCodes.STATE.STATE_PATCH_FAILED,
        expect.objectContaining({
          sbi: invalidParams.sbi,
          grantCode: invalidParams.grantCode,
          errorName: mockError.name,
          errorMessage: `PATCH /state, validation failed: ${mockError.message}`,
          errorReason: mockError.reason,
          errorCode: mockError.code,
          isMongoError: false,
          stack: expect.stringContaining('ValidationError: Validation error')
        })
      )
    })
  })

  describe('stateSave', () => {
    test('should create a new state document and return 201', async () => {
      mockRequest.payload = {
        ...defaultQuery,
        grantVersion: '2',
        state: { key: 'value' }
      }
      saveApplicationState.mockResolvedValue({ upsertedCount: 1 })

      await stateSave.handler(mockRequest, mockH)

      expect(saveApplicationState).toHaveBeenCalledWith({
        sbi: defaultQuery.sbi,
        grantCode: defaultQuery.grantCode,
        grantVersion: '2',
        state: { key: 'value' }
      })
      expect(mockH.response).toHaveBeenCalledWith({
        success: true,
        created: true
      })
      expect(mockH.code).toHaveBeenCalledWith(201)
      expect(logIfApproachingPayloadLimit).toHaveBeenCalled()
    })

    test('passes the creation date through when the save may create the document', async () => {
      const createdAt = new Date('2026-01-02T00:00:00.000Z')
      mockRequest.payload = { ...defaultQuery, grantVersion: '2', state: { key: 'value' }, createdAt }
      saveApplicationState.mockResolvedValue({ upsertedCount: 1 })

      await stateSave.handler(mockRequest, mockH)

      expect(saveApplicationState).toHaveBeenCalledWith({
        sbi: defaultQuery.sbi,
        grantCode: defaultQuery.grantCode,
        grantVersion: '2',
        state: { key: 'value' },
        createdAt
      })
    })

    test('should update an existing state document and return 200', async () => {
      mockRequest.payload = {
        ...defaultQuery,
        grantVersion: '2',
        state: { key: 'updated-value' }
      }
      saveApplicationState.mockResolvedValue({ upsertedCount: 0, modifiedCount: 1 })

      await stateSave.handler(mockRequest, mockH)

      expect(saveApplicationState).toHaveBeenCalledWith({
        sbi: defaultQuery.sbi,
        grantCode: defaultQuery.grantCode,
        grantVersion: '2',
        state: { key: 'updated-value' }
      })
      expect(mockH.response).toHaveBeenCalledWith({
        success: true,
        updated: true
      })
      expect(mockH.code).toHaveBeenCalledWith(200)
    })

    test('rethrows Boom errors (e.g. 400 for a missing applicationRef) instead of masking them as 500', async () => {
      mockRequest.payload = { ...defaultQuery, state: { key: 'value' } }
      const boomError = Object.assign(new Error('Missing ref'), { isBoom: true })
      saveApplicationState.mockRejectedValue(boomError)

      await expect(stateSave.handler(mockRequest, mockH)).rejects.toBe(boomError)
    })

    test('should handle database errors and return 500', async () => {
      mockRequest.payload = {
        ...defaultQuery,
        grantVersion: '2',
        state: { key: 'value' }
      }
      const dbError = new Error('Database error')
      dbError.name = 'MongoError'
      dbError.code = 500
      dbError.reason = 'Some reason'
      dbError.name = 'MongoError'
      saveApplicationState.mockRejectedValue(dbError)

      await stateSave.handler(mockRequest, mockH)

      expect(mockH.response).toHaveBeenCalledWith({
        error: 'Failed to save application state'
      })
      expect(mockH.code).toHaveBeenCalledWith(500)
    })

    test('should validate payload and throw error for invalid data', () => {
      const invalidPayload = {
        // Missing required fields
        state: { key: 'value' }
      }

      const mockValidationRequest = {
        server: mockServer,
        payload: invalidPayload
      }

      const mockError = new Error('Validation error')
      mockError.name = 'ValidationError'
      mockError.code = 404
      mockError.reason = 'Some reason'

      expect(() => stateSave.options.validate.failAction(mockValidationRequest, mockH, mockError)).toThrow(
        'Validation error'
      )
      expect(log).toHaveBeenCalledWith(
        LogCodes.STATE.STATE_SAVE_FAILED,
        expect.objectContaining({
          sbi: invalidPayload.sbi,
          grantCode: invalidPayload.grantCode,
          grantVersion: invalidPayload.grantVersion,
          errorName: mockError.name,
          errorMessage: `POST /state, validation failed: ${mockError.message}`,
          errorReason: mockError.reason,
          errorCode: mockError.code,
          isMongoError: false,
          stack: expect.stringContaining('ValidationError: Validation error')
        })
      )
    })
  })

  describe('stateRetrieve', () => {
    test('should retrieve state and return 200 by default', async () => {
      const mockDocument = { grantVersion: '1.0.0', sbi: 'business123', grantCode: 'grant123', state: { key: 'value' } }
      getApplicationState.mockResolvedValue(mockDocument)
      mockRequest.query = { ...defaultQuery }

      await stateRetrieve.handler(mockRequest, mockH)

      expect(getApplicationState).toHaveBeenCalledWith(defaultQuery)
      expect(mockH.response).toHaveBeenCalledWith(mockDocument)
      expect(mockH.code).toHaveBeenCalledWith(200)
    })

    test('should return 404 when state document is not found', async () => {
      mockRequest.query = defaultQuery
      getApplicationState.mockResolvedValue(null)

      await stateRetrieve.handler(mockRequest, mockH)

      expect(mockH.response).toHaveBeenCalledWith({ error: 'State not found' })
      expect(mockH.code).toHaveBeenCalledWith(404)
    })

    test('should handle database errors and return 500', async () => {
      mockRequest.query = defaultQuery
      const dbError = new Error('Database error')
      dbError.name = 'MongoError'
      dbError.code = 500
      dbError.reason = 'Some reason'
      getApplicationState.mockRejectedValue(dbError)

      await stateRetrieve.handler(mockRequest, mockH)

      expect(mockH.response).toHaveBeenCalledWith({
        error: 'Failed to retrieve application state'
      })
      expect(mockH.code).toHaveBeenCalledWith(500)
    })

    test('should validate query and throw error for invalid data', () => {
      const invalidQuery = {
        // Missing required fields
        grantCode: 'grant123'
      }

      const mockValidationRequest = {
        server: mockServer,
        query: invalidQuery
      }

      const mockError = new Error('Validation error')
      mockError.name = 'ValidationError'
      mockError.code = 404
      mockError.reason = 'Some reason'

      expect(() => stateRetrieve.options.validate.failAction(mockValidationRequest, mockH, mockError)).toThrow(
        'Validation error'
      )
      expect(log).toHaveBeenCalledWith(
        LogCodes.STATE.STATE_RETRIEVE_FAILED,
        expect.objectContaining({
          sbi: invalidQuery.sbi,
          grantCode: invalidQuery.grantCode,
          errorName: mockError.name,
          errorMessage: `GET /state, validation failed: ${mockError.message}`,
          errorReason: mockError.reason,
          errorCode: mockError.code,
          isMongoError: false,
          stack: expect.stringContaining('ValidationError: Validation error')
        })
      )
    })

    test('passes applicationRef through to getApplicationState when supplied', async () => {
      const mockDocument = { grantVersion: '1.0.0', sbi: 'business123', grantCode: 'grant123', applicationRef: 'REF-1' }
      getApplicationState.mockResolvedValue(mockDocument)
      mockRequest.query = { ...defaultQuery, applicationRef: 'REF-1' }

      await stateRetrieve.handler(mockRequest, mockH)

      expect(getApplicationState).toHaveBeenCalledWith({ ...defaultQuery, applicationRef: 'REF-1' })
      expect(mockH.response).toHaveBeenCalledWith(mockDocument)
      expect(mockH.code).toHaveBeenCalledWith(200)
    })
  })

  describe('stateDelete', () => {
    test('should delete state document and return 200', async () => {
      mockRequest.query = defaultQuery
      deleteApplicationState.mockResolvedValue({ _id: 'some-id', grantVersion: '1.0.0' })

      await stateDelete.handler(mockRequest, mockH)

      expect(deleteApplicationState).toHaveBeenCalledWith(defaultQuery)
      expect(mockH.response).toHaveBeenCalledWith({
        success: true,
        deleted: true
      })
      expect(mockH.code).toHaveBeenCalledWith(200)
    })

    test('should return 404 when no document is found to delete', async () => {
      mockRequest.query = defaultQuery
      deleteApplicationState.mockResolvedValue(null)

      await stateDelete.handler(mockRequest, mockH)

      expect(mockH.response).toHaveBeenCalledWith({ error: 'State not found' })
      expect(mockH.code).toHaveBeenCalledWith(404)
    })

    test('rethrows Boom errors (e.g. 400 for a missing applicationRef) instead of masking them as 500', async () => {
      mockRequest.query = defaultQuery
      const boomError = Object.assign(new Error('Missing ref'), { isBoom: true })
      deleteApplicationState.mockRejectedValue(boomError)

      await expect(stateDelete.handler(mockRequest, mockH)).rejects.toBe(boomError)
      expect(mockH.code).not.toHaveBeenCalledWith(500)
    })

    test('should handle database errors and return 500', async () => {
      mockRequest.query = defaultQuery

      const dbError = new Error('Database error')
      dbError.name = 'MongoError'
      dbError.code = 500
      dbError.reason = 'Some reason'

      deleteApplicationState.mockRejectedValue(dbError)

      await stateDelete.handler(mockRequest, mockH)

      expect(mockH.response).toHaveBeenCalledWith({
        error: 'Failed to delete application state'
      })
      expect(mockH.code).toHaveBeenCalledWith(500)
    })

    test('should validate query and throw error for invalid data', () => {
      const invalidQuery = {
        // Missing required fields
        grantCode: 'grant123'
      }

      const mockValidationRequest = {
        server: mockServer,
        query: invalidQuery
      }

      const mockError = new Error('Validation error')
      mockError.name = 'ValidationError'
      mockError.code = 404
      mockError.reason = 'Some reason'

      expect(() => stateDelete.options.validate.failAction(mockValidationRequest, mockH, mockError)).toThrow(
        'Validation error'
      )
      expect(log).toHaveBeenCalledWith(
        LogCodes.STATE.STATE_DELETE_FAILED,
        expect.objectContaining({
          sbi: invalidQuery.sbi,
          grantCode: invalidQuery.grantCode,
          errorName: mockError.name,
          errorMessage: `DELETE /state, validation failed: ${mockError.message}`,
          errorReason: mockError.reason,
          errorCode: mockError.code,
          isMongoError: false,
          stack: expect.stringContaining('ValidationError: Validation error')
        })
      )
    })
  })
})

describe('phaseCode', () => {
  const scope = { sbi: 'business123', grantCode: 'grant123' }
  const versionQuery = 'sbi=business123&grantCode=grant123&grantVersion=1.0.0'
  let server

  beforeEach(async () => {
    jest.clearAllMocks()
    enforceApplicationLock.mockImplementation((_request, h) => h.continue)
    extractLockKeys.mockReturnValue({ ownerId: 'user-1', ...scope })
    saveApplicationState.mockResolvedValue({ upsertedCount: 1 })
    getApplicationState.mockResolvedValue({ _id: 's1' })
    deleteApplicationState.mockResolvedValue({ _id: 's1' })
    patchApplicationState.mockResolvedValue({ _id: 's1' })
    getStateWithFormDefinition.mockResolvedValue({ state: null, upgraded: false })

    server = Hapi.server()
    server.auth.scheme('test', () => ({ authenticate: (_request, h) => h.authenticated({ credentials: {} }) }))
    server.auth.strategy('bearer', 'test')
    server.route([stateSave, stateRetrieve, stateDelete, statePatch, stateWithDefinition])
    await server.initialize()
  })

  afterEach(async () => server.stop())

  const saveState = (phase = {}) =>
    server.inject({ method: 'POST', url: '/state', payload: { ...scope, grantVersion: '1.0.0', state: {}, ...phase } })

  test('saves phase state with its originalApplicationRef', async () => {
    const response = await saveState({ phaseCode: 'phase-two', originalApplicationRef: 'REF-1' })

    expect(response.statusCode).toBe(201)
    expect(saveApplicationState).toHaveBeenCalledWith(
      expect.objectContaining({ phaseCode: 'phase-two', originalApplicationRef: 'REF-1' })
    )
  })

  test.each([
    ['phase state without an originalApplicationRef', { phaseCode: 'phase-two' }],
    ['an originalApplicationRef without a phaseCode', { originalApplicationRef: 'REF-1' }],
    ['an empty phaseCode', { phaseCode: '', originalApplicationRef: 'REF-1' }]
  ])('rejects saving %s', async (_label, phase) => {
    expect((await saveState(phase)).statusCode).toBe(400)
    expect(saveApplicationState).not.toHaveBeenCalled()
  })

  test('saves default-phase state without a phaseCode', async () => {
    expect((await saveState()).statusCode).toBe(201)
    const [{ phaseCode, originalApplicationRef }] = saveApplicationState.mock.calls[0]
    expect(phaseCode).toBeUndefined()
    expect(originalApplicationRef).toBeUndefined()
  })

  test.each([
    ['GET', `/state?${versionQuery}&phaseCode=phase-two`, undefined, getApplicationState],
    ['DELETE', `/state?${versionQuery}&phaseCode=phase-two`, undefined, deleteApplicationState],
    [
      'PATCH',
      '/state/business123/grant123/1.0.0?phaseCode=phase-two',
      { state: { applicationStatus: 'SUBMITTED' } },
      patchApplicationState
    ],
    ['POST', '/state/with-definition?phaseCode=phase-two', scope, getStateWithFormDefinition]
  ])('%s %s selects the phase state', async (method, url, payload, serviceFunction) => {
    expect((await server.inject({ method, url, payload })).statusCode).toBe(200)
    expect(serviceFunction).toHaveBeenCalledWith(expect.objectContaining({ phaseCode: 'phase-two' }))
  })
})
