import { createServer } from '../../server'
import {
  acquireOrRefreshApplicationLock,
  releaseApplicationLock,
  releaseAllApplicationLocksForOwner,
  saveApplicationState,
  getApplicationState,
  deleteApplicationState,
  patchApplicationState,
  insertSubmission,
  findSubmissions,
  getStateWithFormDefinition,
  purgeApplications,
  clearTestData
} from './state.service'
import { initStateRepository } from './state.repository'
import { resolveLatestVersion, resolveLatestVersionWithinMajor, getDefinition } from '../config/config.service.js'
import { log, LogCodes } from '../../common/helpers/logging/log.js'

jest.mock('../config/config.service.js', () => ({
  resolveLatestVersion: jest.fn(),
  resolveLatestVersionWithinMajor: jest.fn(),
  getDefinition: jest.fn()
}))

jest.mock('../../common/helpers/logging/log.js', () => {
  const actual = jest.requireActual('../../common/helpers/logging/log.js')
  return { ...actual, log: jest.fn() }
})

describe('application locks', () => {
  let server
  beforeAll(async () => {
    server = await createServer()
    await server.initialize()
  })

  afterAll(async () => {
    await server.stop({ timeout: 0 })
  })

  afterEach(async () => {
    jest.clearAllMocks()
    await server.stateDb.collection('state__grant_application_locks').deleteMany({})
  })

  test('acquire and release lock', async () => {
    const params = {
      grantCode: 'EGWA',
      grantVersion: '1.0.0',
      sbi: '800000902',
      ownerId: 'user-1'
    }

    const lock = await acquireOrRefreshApplicationLock(params)
    expect(lock).toBeTruthy()

    const released = await releaseApplicationLock(params)
    expect(released).toBe(true)

    const lock2 = await acquireOrRefreshApplicationLock(params)
    expect(lock2).toBeTruthy()
  })

  test('legacy integer grantVersion is persisted as a semver string', async () => {
    const lock = await acquireOrRefreshApplicationLock({
      grantCode: 'EGWA',
      grantVersion: 1,
      sbi: '800000902',
      ownerId: 'user-1'
    })

    expect(lock).toBeTruthy()
    expect(lock.grantVersion).toBe('1.0.0')

    const stored = await server.stateDb
      .collection('state__grant_application_locks')
      .findOne({ grantCode: 'EGWA', sbi: '800000902', ownerId: 'user-1' })
    expect(stored.grantVersion).toBe('1.0.0')

    // Releasing with the same legacy value resolves to the same semver lock
    const released = await releaseApplicationLock({
      grantCode: 'EGWA',
      grantVersion: 1,
      sbi: '800000902',
      ownerId: 'user-1'
    })
    expect(released).toBe(true)
  })

  test('expired lock can be taken over by another user', async () => {
    const now = new Date()

    await server.stateDb.collection('state__grant_application_locks').insertOne({
      grantCode: 'EGWA',
      grantVersion: '1.0.0',
      sbi: '106',
      ownerId: 'user-1',
      lockedAt: now,
      expiresAt: new Date(now.getTime() - 60_000) // expired
    })

    const lock = await acquireOrRefreshApplicationLock({
      grantCode: 'EGWA',
      grantVersion: '1.0.0',
      sbi: '106',
      ownerId: 'user-2'
    })

    expect(lock).not.toBeNull()
    expect(lock.ownerId).toBe('user-2')
  })

  test('same user can reacquire their own lock (re-entrant)', async () => {
    const params = { grantCode: 'EGWA', grantVersion: '1.0.0', sbi: '106', ownerId: 'user-1' }

    await acquireOrRefreshApplicationLock(params)
    const second = await acquireOrRefreshApplicationLock(params)

    expect(second.ownerId).toBe('user-1')
  })

  test('returns null on duplicate key error (11000)', async () => {
    const fakeDb = {
      collection: () => ({
        findOneAndUpdate: () => {
          throw Object.assign(new Error('Duplicate'), {
            name: 'MongoServerError',
            code: 11000
          })
        }
      })
    }

    initStateRepository(fakeDb)
    const result = await acquireOrRefreshApplicationLock({
      grantCode: 'EGWA',
      grantVersion: '1.0.0',
      sbi: '106',
      ownerId: 'user-1'
    })
    initStateRepository(server.stateDb)

    expect(result).toBeNull()
  })

  test('acquireOrRefreshApplicationLock re-throws on non-11000 error', async () => {
    const fakeDb = {
      collection: () => ({
        findOneAndUpdate: () => {
          throw Object.assign(new Error('Mongo exploded'), { name: 'MongoServerError', code: 123 })
        }
      })
    }

    const params = { grantCode: 'EGWA', grantVersion: '1.0.0', sbi: '106', ownerId: 'user-1' }

    initStateRepository(fakeDb)
    await expect(acquireOrRefreshApplicationLock(params)).rejects.toThrow('Mongo exploded')
    initStateRepository(server.stateDb)
  })

  test('releaseApplicationLock re-throws on error', async () => {
    const fakeDb = {
      collection: () => ({
        deleteOne: () => {
          throw Object.assign(new Error('Mongo exploded'), { name: 'MongoServerError', code: 123 })
        }
      })
    }

    const params = { grantCode: 'EGWA', grantVersion: '1.0.0', sbi: '106', ownerId: 'user-1' }

    initStateRepository(fakeDb)
    await expect(releaseApplicationLock(params)).rejects.toThrow('Mongo exploded')
    initStateRepository(server.stateDb)
  })

  test('releaseAllApplicationLocksForOwner deletes all locks', async () => {
    const db = server.stateDb

    await db.collection('state__grant_application_locks').deleteMany({ ownerId: 'user-1' })
    await db.collection('state__grant_application_locks').insertMany([
      { grantCode: 'A', grantVersion: '1.0.0', sbi: '1', ownerId: 'user-1' },
      { grantCode: 'B', grantVersion: '1.0.0', sbi: '2', ownerId: 'user-1' }
    ])

    const deletedCount = await releaseAllApplicationLocksForOwner({ ownerId: 'user-1' })

    expect(deletedCount).toBe(2)
  })

  test('releaseAllApplicationLocksForOwner re-throws on error', async () => {
    const fakeDb = {
      collection: () => ({
        deleteMany: () => {
          throw Object.assign(new Error('Mongo exploded'), {
            name: 'MongoServerError',
            code: 123
          })
        }
      })
    }

    initStateRepository(fakeDb)
    await expect(releaseAllApplicationLocksForOwner({ ownerId: 'user-1' })).rejects.toThrow('Mongo exploded')
    initStateRepository(server.stateDb)
  })
})

describe('state CRUD service pass-throughs', () => {
  let server

  beforeAll(async () => {
    server = await createServer()
    await server.initialize()
  })

  afterAll(async () => {
    await server.stop({ timeout: 0 })
  })

  afterEach(() => {
    initStateRepository(server.stateDb)
  })

  const params = { sbi: '123456789', grantCode: 'EGWA', grantVersion: '1.0.0' }
  // Saves without a phaseCode are scoped to the default phase.
  const DEFAULT_PHASE = { phaseCode: { $exists: false } }

  test('saveApplicationState delegates to repository', async () => {
    const fakeDb = {
      collection: () => ({
        updateOne: () => ({ upsertedCount: 1 }),
        countDocuments: () => 0
      })
    }
    initStateRepository(fakeDb)
    const result = await saveApplicationState({ ...params, state: {} })
    expect(result).toEqual({ upsertedCount: 1 })
  })

  test('saveApplicationState persists decomposed semver fields on insert', async () => {
    let capturedFilter
    let capturedUpdate
    const fakeDb = {
      collection: () => ({
        updateOne: (filter, update) => {
          capturedFilter = filter
          capturedUpdate = update
          return { upsertedCount: 1 }
        },
        countDocuments: () => 0
      })
    }
    initStateRepository(fakeDb)

    await saveApplicationState({ sbi: '123456789', grantCode: 'EGWA', grantVersion: 1, state: {} })

    expect(capturedFilter.grantVersion).toBe('1.0.0')
    expect(capturedUpdate.$setOnInsert).toMatchObject({ pinnedMajor: 1, major: 1, minor: 0, patch: 0 })
  })

  test('saveApplicationState passes a given creation date to the repository for a multi-application insert', async () => {
    getDefinition.mockResolvedValueOnce({ allowMultipleApplications: true })
    let capturedUpdate
    const fakeDb = {
      collection: () => ({
        updateOne: (_filter, update) => {
          capturedUpdate = update
          return { upsertedCount: 1 }
        },
        countDocuments: () => 0
      })
    }
    initStateRepository(fakeDb)
    const createdAt = new Date('2026-01-02T00:00:00.000Z')

    await saveApplicationState({ ...params, state: { $$__referenceNumber: 'REF-1' }, createdAt })

    expect(capturedUpdate.$setOnInsert.createdAt).toBe(createdAt)
  })

  test('saveApplicationState drops a given creation date for a single-application save', async () => {
    let capturedUpdate
    const fakeDb = {
      collection: () => ({
        updateOne: (_filter, update) => {
          capturedUpdate = update
          return { upsertedCount: 1 }
        },
        countDocuments: () => 0
      })
    }
    initStateRepository(fakeDb)
    const createdAt = new Date('2026-01-02T00:00:00.000Z')

    await saveApplicationState({ ...params, state: {}, createdAt })

    expect(capturedUpdate.$setOnInsert.createdAt).toBeInstanceOf(Date)
    expect(capturedUpdate.$setOnInsert.createdAt).not.toBe(createdAt)
  })

  test('saveApplicationState treats allowMultipleApplications as false when no form definition is found', async () => {
    getDefinition.mockResolvedValueOnce(null)
    let capturedFilter
    const fakeDb = {
      collection: () => ({
        updateOne: (filter) => {
          capturedFilter = filter
          return { upsertedCount: 1 }
        },
        countDocuments: () => 0
      })
    }
    initStateRepository(fakeDb)

    await saveApplicationState({ ...params, state: { $$__referenceNumber: 'REF-1' } })

    expect(capturedFilter).toEqual({
      sbi: params.sbi,
      grantCode: params.grantCode,
      grantVersion: params.grantVersion,
      ...DEFAULT_PHASE
    })
  })

  test('saveApplicationState folds applicationRef into the filter when the grant allows multiple applications', async () => {
    getDefinition.mockResolvedValueOnce({ allowMultipleApplications: true })
    let capturedFilter
    let capturedUpdate
    const fakeDb = {
      collection: () => ({
        updateOne: (filter, update) => {
          capturedFilter = filter
          capturedUpdate = update
          return { upsertedCount: 1 }
        },
        countDocuments: () => 0
      })
    }
    initStateRepository(fakeDb)

    await saveApplicationState({ ...params, state: { $$__referenceNumber: 'REF-1' } })

    expect(capturedFilter).toEqual({
      sbi: params.sbi,
      grantCode: params.grantCode,
      applicationRef: 'REF-1',
      ...DEFAULT_PHASE
    })
    expect(capturedUpdate.$set.allowMultipleApplications).toBe(true)
    expect(capturedUpdate.$set.applicationRef).toBe('REF-1')
    expect(getDefinition).toHaveBeenCalledWith(params.grantCode, 1, 0, 0)
  })

  test('saveApplicationState falls back to the grant latest version when the exact version has no definition', async () => {
    // A multi-application grant must not silently degrade to single-application
    // keying just because the exact version being saved is not stored.
    getDefinition.mockResolvedValueOnce(null)
    resolveLatestVersion.mockResolvedValueOnce({ allowMultipleApplications: true })
    let capturedFilter
    const fakeDb = {
      collection: () => ({
        updateOne: (filter) => {
          capturedFilter = filter
          return { upsertedCount: 1 }
        },
        countDocuments: () => 0
      })
    }
    initStateRepository(fakeDb)

    await saveApplicationState({ ...params, state: { $$__referenceNumber: 'REF-1' } })

    expect(capturedFilter).toEqual({
      sbi: params.sbi,
      grantCode: params.grantCode,
      applicationRef: 'REF-1',
      ...DEFAULT_PHASE
    })
  })

  test('saveApplicationState keeps ref-keying when the grant was reverted to single but the SBI holds several applications', async () => {
    getDefinition.mockResolvedValueOnce({ allowMultipleApplications: false })
    let capturedFilter
    const fakeDb = {
      collection: () => ({
        updateOne: (filter) => {
          capturedFilter = filter
          return { upsertedCount: 0 }
        },
        countDocuments: () => 2
      })
    }
    initStateRepository(fakeDb)

    await saveApplicationState({ ...params, state: { $$__referenceNumber: 'REF-1' } })

    expect(capturedFilter).toEqual({
      sbi: params.sbi,
      grantCode: params.grantCode,
      applicationRef: 'REF-1',
      ...DEFAULT_PHASE
    })
  })

  test('saveApplicationState warns when a reverted flag is ignored for an SBI with several applications', async () => {
    getDefinition.mockResolvedValueOnce({ allowMultipleApplications: false })
    const fakeDb = {
      collection: () => ({
        updateOne: () => ({ upsertedCount: 0 }),
        countDocuments: () => 2
      })
    }
    initStateRepository(fakeDb)

    await saveApplicationState({ ...params, state: { $$__referenceNumber: 'REF-1' } })

    expect(log).toHaveBeenCalledWith(
      LogCodes.STATE.STATE_MULTIPLE_APPLICATIONS_FLAG_IGNORED,
      expect.objectContaining({ sbi: params.sbi, grantCode: params.grantCode })
    )
  })

  test('saveApplicationState does not warn when the SBI holds a single application', async () => {
    getDefinition.mockResolvedValueOnce({ allowMultipleApplications: false })
    const fakeDb = {
      collection: () => ({
        updateOne: () => ({ upsertedCount: 0 }),
        countDocuments: () => 1
      })
    }
    initStateRepository(fakeDb)

    await saveApplicationState({ ...params, state: { $$__referenceNumber: 'REF-1' } })

    expect(log).not.toHaveBeenCalledWith(LogCodes.STATE.STATE_MULTIPLE_APPLICATIONS_FLAG_IGNORED, expect.anything())
  })

  test('saveApplicationState does not fold applicationRef into the filter when the grant does not allow multiple applications', async () => {
    getDefinition.mockResolvedValueOnce({ allowMultipleApplications: false })
    let capturedFilter
    const fakeDb = {
      collection: () => ({
        updateOne: (filter) => {
          capturedFilter = filter
          return { upsertedCount: 0 }
        },
        countDocuments: () => 0
      })
    }
    initStateRepository(fakeDb)

    await saveApplicationState({ ...params, state: { $$__referenceNumber: 'REF-1' } })

    expect(capturedFilter).toEqual({
      sbi: params.sbi,
      grantCode: params.grantCode,
      grantVersion: params.grantVersion,
      ...DEFAULT_PHASE
    })
  })

  test('getApplicationState delegates to repository', async () => {
    const fakeDb = {
      collection: () => ({
        findOne: () => ({ sbi: '123456789', state: {} })
      })
    }
    initStateRepository(fakeDb)
    const result = await getApplicationState(params)
    expect(result).toEqual({ sbi: '123456789', state: {} })
  })

  test('deleteApplicationState delegates to repository', async () => {
    const fakeDb = {
      collection: () => ({
        countDocuments: async () => 1,
        findOneAndDelete: () => ({ _id: 'abc', ...params })
      })
    }
    initStateRepository(fakeDb)
    const result = await deleteApplicationState(params)
    expect(result).toMatchObject(params)
  })

  test('patchApplicationState delegates to repository', async () => {
    const fakeDb = {
      collection: () => ({
        countDocuments: async () => 1,
        findOneAndUpdate: () => ({ ...params, state: { applicationStatus: 'submitted' } })
      })
    }
    initStateRepository(fakeDb)
    const result = await patchApplicationState({ ...params, applicationStatus: 'submitted' })
    expect(result).toMatchObject(params)
  })

  test('insertSubmission delegates to repository', async () => {
    const submission = {
      sbi: '123',
      grantCode: 'EGWA',
      grantVersion: '1.0.0',
      referenceNumber: 'REF1',
      submittedAt: new Date()
    }
    const fakeDb = {
      collection: () => ({
        insertOne: () => ({ insertedId: 'abc' })
      })
    }
    initStateRepository(fakeDb)
    const result = await insertSubmission(submission)
    expect(result).toEqual({ insertedId: 'abc' })
  })

  test('findSubmissions delegates to repository', async () => {
    const fakeDb = {
      collection: () => ({
        find: () => ({ sort: () => ({ toArray: () => [{ sbi: '123' }] }) })
      })
    }
    initStateRepository(fakeDb)
    const result = await findSubmissions({ sbi: '123' })
    expect(result).toEqual([{ sbi: '123' }])
  })
})

describe('getStateWithFormDefinition orchestration', () => {
  const baseParams = { sbi: '123456789', grantCode: 'EGWA', ownerId: 'user-1' }

  /**
   * Builds a fake state db where the latest-state finder resolves to `existingState`
   * and exposes spies for the version-update and lock-acquire collection calls.
   *
   * @param {object|null} existingState - the doc the latest-state finder resolves to
   * @param {object|null} [acquiredLock] - what the lock acquisition resolves to
   *   (a truthy lock by default; pass `null` to simulate a lock held by another owner)
   */
  const buildStateDb = (existingState, acquiredLock = { _id: 'lock-1' }) => {
    const stateUpdate = jest.fn().mockImplementation((_filter, update) => ({
      _id: 'state-1',
      grantVersion: update.$set.grantVersion,
      major: update.$set.major,
      minor: update.$set.minor,
      patch: update.$set.patch
    }))
    // The lock is acquired inside the orchestrator, against the resolved version,
    // via acquireOrRefreshApplicationLock's findOneAndUpdate.
    const lockAcquire = jest.fn().mockResolvedValue(acquiredLock)
    // Best-effort release of the old-version lock after an upgrade -> deleteOne.
    const lockRelease = jest.fn().mockResolvedValue({ deletedCount: 1 })

    const fakeDb = {
      collection: (name) => {
        if (name === 'state__grant_application_locks') {
          return { findOneAndUpdate: lockAcquire, deleteOne: lockRelease }
        }
        return {
          find: () => ({
            sort: () => ({ limit: () => ({ next: () => Promise.resolve(existingState) }) })
          }),
          findOneAndUpdate: stateUpdate
        }
      }
    }

    return { fakeDb, stateUpdate, lockAcquire, lockRelease }
  }

  afterEach(() => {
    jest.clearAllMocks()
    initStateRepository(null)
  })

  test('no state + latest definition exists -> returns { definition, state: null } with no state write but a lock acquired', async () => {
    const definition = { grantCode: 'EGWA', major: 2, minor: 1, patch: 0 }
    resolveLatestVersion.mockResolvedValue(definition)
    const { fakeDb, stateUpdate, lockAcquire } = buildStateDb(null)
    initStateRepository(fakeDb)

    const result = await getStateWithFormDefinition(baseParams)

    expect(resolveLatestVersion).toHaveBeenCalledWith('EGWA')
    expect(result).toEqual({ definition, state: null, upgraded: false })
    expect(stateUpdate).not.toHaveBeenCalled()
    // Lock acquired against the resolved version even though no state was written.
    expect(lockAcquire).toHaveBeenCalledWith(
      expect.objectContaining({ grantCode: 'EGWA', grantVersion: '2.1.0', sbi: '123456789' }),
      expect.anything(),
      expect.anything()
    )
  })

  test('no state + no definition -> returns null without acquiring a lock', async () => {
    resolveLatestVersion.mockResolvedValue(null)
    const { fakeDb, lockAcquire } = buildStateDb(null)
    initStateRepository(fakeDb)

    const result = await getStateWithFormDefinition(baseParams)

    expect(result).toBeNull()
    expect(lockAcquire).not.toHaveBeenCalled()
  })

  test('existing state + version unchanged -> read-only, acquires lock and returns stored state', async () => {
    const existingState = { _id: 'state-1', grantVersion: '1.3.0', pinnedMajor: 1, major: 1, minor: 3, patch: 0 }
    const definition = { grantCode: 'EGWA', major: 1, minor: 3, patch: 0 }
    resolveLatestVersionWithinMajor.mockResolvedValue(definition)
    const { fakeDb, stateUpdate, lockAcquire, lockRelease } = buildStateDb(existingState)
    initStateRepository(fakeDb)

    const result = await getStateWithFormDefinition(baseParams)

    expect(resolveLatestVersionWithinMajor).toHaveBeenCalledWith('EGWA', 1)
    expect(result).toEqual({ definition, state: existingState, upgraded: false })
    expect(stateUpdate).not.toHaveBeenCalled()
    expect(lockAcquire).toHaveBeenCalledWith(
      expect.objectContaining({ grantCode: 'EGWA', grantVersion: '1.3.0', sbi: '123456789' }),
      expect.anything(),
      expect.anything()
    )
    // No upgrade -> no old-version lock to release.
    expect(lockRelease).not.toHaveBeenCalled()
  })

  test('existing state + version changed -> acquires lock on resolved version and persists upgrade', async () => {
    const existingState = { _id: 'state-1', grantVersion: '1.0.0', pinnedMajor: 1, major: 1, minor: 0, patch: 0 }
    const definition = { grantCode: 'EGWA', major: 1, minor: 4, patch: 2 }
    resolveLatestVersionWithinMajor.mockResolvedValue(definition)
    const { fakeDb, stateUpdate, lockAcquire, lockRelease } = buildStateDb(existingState)
    initStateRepository(fakeDb)

    const result = await getStateWithFormDefinition(baseParams)

    expect(stateUpdate).toHaveBeenCalledWith(
      { _id: 'state-1' },
      {
        $set: { grantVersion: '1.4.2', major: 1, minor: 4, patch: 2 },
        $currentDate: { updatedAt: true }
      },
      { returnDocument: 'after' }
    )
    // The lock is acquired directly against the resolved version.
    expect(lockAcquire).toHaveBeenCalledWith(
      expect.objectContaining({ grantCode: 'EGWA', grantVersion: '1.4.2', sbi: '123456789' }),
      expect.anything(),
      expect.anything()
    )
    expect(result.definition).toBe(definition)
    expect(result.state.grantVersion).toBe('1.4.2')
    expect(result.upgraded).toBe(true)
    expect(result.fromVersion).toBe('1.0.0')
    expect(result.toVersion).toBe('1.4.2')
    // Best-effort release of the now-orphaned lock on the previous version.
    expect(lockRelease).toHaveBeenCalledWith(
      expect.objectContaining({ grantCode: 'EGWA', grantVersion: '1.0.0', sbi: '123456789', ownerId: 'user-1' })
    )
    // The version upgrade is logged.
    expect(log).toHaveBeenCalledWith(LogCodes.STATE.STATE_VERSION_UPGRADED, {
      sbi: '123456789',
      grantCode: 'EGWA',
      fromVersion: '1.0.0',
      toVersion: '1.4.2'
    })
  })

  test('existing state + version changed -> upgrade still succeeds if old-lock release fails', async () => {
    const existingState = { _id: 'state-1', grantVersion: '1.0.0', pinnedMajor: 1, major: 1, minor: 0, patch: 0 }
    const definition = { grantCode: 'EGWA', major: 1, minor: 4, patch: 2 }
    resolveLatestVersionWithinMajor.mockResolvedValue(definition)
    const { fakeDb, lockRelease } = buildStateDb(existingState)
    // Simulate the old-version lock release throwing -> must be swallowed.
    lockRelease.mockRejectedValue(new Error('release boom'))
    initStateRepository(fakeDb)

    const result = await getStateWithFormDefinition(baseParams)

    expect(result.upgraded).toBe(true)
    expect(result.toVersion).toBe('1.4.2')
    expect(lockRelease).toHaveBeenCalled()
  })

  test('lock held by another owner -> throws 423 Locked', async () => {
    const definition = { grantCode: 'EGWA', major: 2, minor: 1, patch: 0 }
    resolveLatestVersion.mockResolvedValue(definition)
    // Acquisition resolves to null -> the lock is held by someone else.
    const { fakeDb, stateUpdate } = buildStateDb(null, null)
    initStateRepository(fakeDb)

    await expect(getStateWithFormDefinition(baseParams)).rejects.toMatchObject({
      isBoom: true,
      output: { statusCode: 423 }
    })
    expect(stateUpdate).not.toHaveBeenCalled()
  })

  test('existing state with no pinnedMajor falls back to major', async () => {
    const existingState = { _id: 'state-1', grantVersion: '2.0.0', major: 2, minor: 0, patch: 0 }
    const definition = { grantCode: 'EGWA', major: 2, minor: 0, patch: 0 }
    resolveLatestVersionWithinMajor.mockResolvedValue(definition)
    const { fakeDb } = buildStateDb(existingState)
    initStateRepository(fakeDb)

    await getStateWithFormDefinition(baseParams)

    expect(resolveLatestVersionWithinMajor).toHaveBeenCalledWith('EGWA', 2)
  })

  test('existing state + no definition within major -> returns null without acquiring a lock', async () => {
    const existingState = { _id: 'state-1', grantVersion: '1.0.0', pinnedMajor: 1, major: 1, minor: 0, patch: 0 }
    resolveLatestVersionWithinMajor.mockResolvedValue(null)
    const { fakeDb, stateUpdate, lockAcquire } = buildStateDb(existingState)
    initStateRepository(fakeDb)

    const result = await getStateWithFormDefinition(baseParams)

    expect(result).toBeNull()
    expect(stateUpdate).not.toHaveBeenCalled()
    expect(lockAcquire).not.toHaveBeenCalled()
  })

  describe('includeDefinition: false (state-only)', () => {
    test('existing state -> returns the stored state with no definition, skipping all definition resolution', async () => {
      const existingState = { _id: 'state-1', grantVersion: '1.3.0', pinnedMajor: 1, major: 1, minor: 3, patch: 0 }
      const { fakeDb, stateUpdate, lockAcquire, lockRelease } = buildStateDb(existingState)
      initStateRepository(fakeDb)

      const result = await getStateWithFormDefinition({ ...baseParams, includeDefinition: false })

      // No definition resolution happens at all in state-only mode.
      expect(resolveLatestVersion).not.toHaveBeenCalled()
      expect(resolveLatestVersionWithinMajor).not.toHaveBeenCalled()
      // The result omits `definition` entirely and reports no upgrade.
      expect(result).toEqual({ state: existingState, upgraded: false })
      expect(result).not.toHaveProperty('definition')
      // No version-upgrade write occurs.
      expect(stateUpdate).not.toHaveBeenCalled()
      expect(lockRelease).not.toHaveBeenCalled()
      // The lock is acquired against the state's own existing version.
      expect(lockAcquire).toHaveBeenCalledWith(
        expect.objectContaining({ grantCode: 'EGWA', grantVersion: '1.3.0', sbi: '123456789' }),
        expect.anything(),
        expect.anything()
      )
    })

    test('no state -> returns { state: null } without resolving a definition or acquiring a lock', async () => {
      const { fakeDb, stateUpdate, lockAcquire } = buildStateDb(null)
      initStateRepository(fakeDb)

      const result = await getStateWithFormDefinition({ ...baseParams, includeDefinition: false })

      expect(resolveLatestVersion).not.toHaveBeenCalled()
      expect(resolveLatestVersionWithinMajor).not.toHaveBeenCalled()
      expect(result).toEqual({ state: null, upgraded: false })
      expect(result).not.toHaveProperty('definition')
      expect(stateUpdate).not.toHaveBeenCalled()
      expect(lockAcquire).not.toHaveBeenCalled()
    })

    test('existing state but lock held by another owner -> throws 423 Locked', async () => {
      const existingState = { _id: 'state-1', grantVersion: '1.3.0', pinnedMajor: 1, major: 1, minor: 3, patch: 0 }
      // Acquisition resolves to null -> the lock is held by someone else.
      const { fakeDb } = buildStateDb(existingState, null)
      initStateRepository(fakeDb)

      await expect(getStateWithFormDefinition({ ...baseParams, includeDefinition: false })).rejects.toMatchObject({
        isBoom: true,
        output: { statusCode: 423 }
      })
    })
  })
})

describe('purgeApplications', () => {
  let server

  beforeAll(async () => {
    server = await createServer()
    await server.initialize()
  })

  afterAll(async () => {
    await server.stop({ timeout: 0 })
  })

  afterEach(() => {
    jest.clearAllMocks()
    initStateRepository(server.stateDb)
  })

  test('purges matching unsubmitted applications by versionRule', async () => {
    let capturedIds

    const fakeDb = {
      collection: () => ({
        find: () => ({
          toArray: async () => [
            { _id: '1', grantVersion: '1.0.0' },
            { _id: '2', grantVersion: '1.5.0' },
            { _id: '3', grantVersion: '2.0.0' }
          ]
        }),
        updateMany: (filter) => {
          capturedIds = filter._id.$in
          return { modifiedCount: 2 }
        }
      })
    }

    initStateRepository(fakeDb)

    const result = await purgeApplications({
      grantCode: 'EGWA',
      versionRule: '<2.0.0'
    })

    expect(capturedIds).toEqual(expect.arrayContaining(['1', '2']))
    expect(result).toBe(2)
  })

  test('returns 0 when no applications match rule', async () => {
    const fakeDb = {
      collection: () => ({
        find: () => ({
          toArray: async () => [] // <- key fix
        }),
        updateMany: () => ({ modifiedCount: 10 })
      })
    }

    initStateRepository(fakeDb)

    const result = await purgeApplications({
      grantCode: 'EGWA',
      versionRule: '<2.0.0'
    })

    expect(result).toBe(0)
  })

  test('re-throws when repository fails', async () => {
    const fakeDb = {
      collection: () => ({
        find: () => ({
          toArray: async () => {
            throw new Error('db exploded')
          }
        })
      })
    }

    initStateRepository(fakeDb)

    await expect(
      purgeApplications({
        grantCode: 'EGWA',
        versionRule: '<2.0.0'
      })
    ).rejects.toThrow('db exploded')
  })
})

describe('clearTestData', () => {
  let server

  beforeAll(async () => {
    server = await createServer()
    await server.initialize()
  })

  afterAll(async () => {
    await server.stop({ timeout: 0 })
  })

  afterEach(() => {
    jest.clearAllMocks()
    initStateRepository(server.stateDb)
  })

  test('deletes state, submissions, and locks for the given sbi/grantCode and reports counts', async () => {
    const deleteManyCalls = []
    const fakeDb = {
      collection: (name) => ({
        deleteMany: (filter) => {
          deleteManyCalls.push({ name, filter })
          return { deletedCount: name === 'state__grant_application_state' ? 2 : 1 }
        }
      })
    }

    initStateRepository(fakeDb)

    const result = await clearTestData({ sbi: '123456789', grantCode: 'EGWA' })

    expect(deleteManyCalls).toEqual(
      expect.arrayContaining([
        { name: 'state__grant_application_state', filter: { sbi: '123456789', grantCode: 'EGWA' } },
        { name: 'state__grant_application_submissions', filter: { sbi: '123456789', grantCode: 'EGWA' } },
        { name: 'state__grant_application_locks', filter: { sbi: '123456789', grantCode: 'EGWA' } }
      ])
    )
    expect(result).toEqual({
      stateDeletedCount: 2,
      submissionsDeletedCount: 1,
      locksDeletedCount: 1
    })
  })

  test('re-throws when a repository call fails', async () => {
    const fakeDb = {
      collection: () => ({
        deleteMany: () => {
          throw new Error('db exploded')
        }
      })
    }

    initStateRepository(fakeDb)

    await expect(clearTestData({ sbi: '123456789', grantCode: 'EGWA' })).rejects.toThrow('db exploded')
  })
})
