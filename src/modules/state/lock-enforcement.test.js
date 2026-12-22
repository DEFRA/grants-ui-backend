import {
  TEST_AUTH_TOKEN,
  TEST_ENCRYPTION_KEY,
  APPLICATION_LOCK_TOKEN_SECRET
} from '../../test-helpers/auth-constants.js'
import { acquireOrRefreshApplicationLock } from './state.service.js'
import { up as createStateIndexes } from '~/migrations/state/20260603163943-create-indexes.js'
import { up as renameCollections } from '~/migrations/state/20260609132200-rename-collections.js'
import { enforceApplicationLock } from './lock-enforcement.js'
import jwt from 'jsonwebtoken'
import { config } from '../../config.js'

function createLockToken({ sub = 'user-1', sbi = '123456789', grantCode = 'EGWA', grantVersion = '1.0.0' } = {}) {
  return jwt.sign(
    {
      sub,
      sbi,
      grantCode,
      grantVersion,
      typ: 'lock'
    },
    APPLICATION_LOCK_TOKEN_SECRET,
    {
      issuer: 'grants-ui',
      audience: 'grants-backend'
    }
  )
}

describe('applicationLockPlugin (JWT-based locking)', () => {
  let server

  beforeAll(async () => {
    process.env.GRANTS_UI_BACKEND_AUTH_TOKEN = TEST_AUTH_TOKEN
    process.env.GRANTS_UI_BACKEND_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY
    process.env.APPLICATION_LOCK_TOKEN_SECRET = APPLICATION_LOCK_TOKEN_SECRET
    config.set('applicationLock.secret', process.env.APPLICATION_LOCK_TOKEN_SECRET)
    const { createServer } = await import('../../server.js')
    server = await createServer()
    await server.initialize()
    // Indexes are owned by migrate-mongo migrations, so create them explicitly
    // here for the unique-lock constraint under test.
    await createStateIndexes(server.stateDb)
    // Run rename migration to align collection names
    await renameCollections(server.stateDb)
    // Ensure the index exists on the final collection the repository uses
    // under test as we use a shared in-memory database here so we can't
    // guarantee the rename will correctly bring indexes over to the renamed
    // collection.
    await server.stateDb
      .collection('state__grant_application_locks')
      .createIndex({ grantCode: 1, grantVersion: 1, sbi: 1 }, { unique: true })

    server.route({
      method: 'GET',
      path: '/test',
      options: {
        pre: [{ method: enforceApplicationLock }]
      },
      handler: () => ({ ok: true })
    })

    server.route({
      method: 'POST',
      path: '/test',
      options: { pre: [{ method: enforceApplicationLock }] },
      handler: () => ({ ok: true })
    })
  })

  afterEach(async () => {
    await server.stateDb.collection('state__grant_application_locks').deleteMany({})
    await server.stateDb.collection('state__grant_application_submissions').deleteMany({})
  })

  afterAll(async () => {
    await server.stop({ timeout: 0 })
  })

  test('401 when lock token header is missing', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/test'
    })

    expect(res.statusCode).toBe(401)
  })

  test('401 when lock token is invalid', async () => {
    const res = await server.inject({
      method: 'GET',
      url: '/test',
      headers: {
        'x-application-lock-owner': 'not-a-jwt'
      }
    })

    expect(res.statusCode).toBe(401)
  })

  test('401 when lock token has wrong audience', async () => {
    const badToken = jwt.sign(
      { sub: 'user-1', sbi: '123456789', grantCode: 'EGWA', grantVersion: '1.0.0', typ: 'lock' },
      APPLICATION_LOCK_TOKEN_SECRET,
      {
        issuer: 'grants-ui',
        audience: 'wrong-audience'
      }
    )

    const res = await server.inject({
      method: 'GET',
      url: '/test',
      headers: {
        'x-application-lock-owner': badToken
      }
    })

    expect(res.statusCode).toBe(401)
  })

  test('rejects lock token with invalid grantVersion', async () => {
    const badToken = jwt.sign(
      { sub: 'user-1', sbi: 'SBI-123', grantCode: 'EGWA', grantVersion: '', typ: 'lock' },
      APPLICATION_LOCK_TOKEN_SECRET,
      { issuer: 'grants-ui', audience: 'grants-backend' }
    )

    const res = await server.inject({
      method: 'GET',
      url: '/test',
      headers: { 'x-application-lock-owner': badToken }
    })

    expect(res.statusCode).toBe(400)
    expect(res.result.message).toBe('Invalid grantVersion in lock token')
  })

  test('rejects lock token with invalid lock token type', async () => {
    const badToken = jwt.sign(
      { sub: 'user-1', sbi: 'SBI-123', grantCode: 'EGWA', grantVersion: '1.0.0', typ: 'other' },
      APPLICATION_LOCK_TOKEN_SECRET,
      { issuer: 'grants-ui', audience: 'grants-backend' }
    )

    const res = await server.inject({
      method: 'GET',
      url: '/test',
      headers: { 'x-application-lock-owner': badToken }
    })

    expect(res.statusCode).toBe(401)
    expect(res.result.message).toBe('Invalid lock token type')
  })

  test('rejects lock token with invalid userId', async () => {
    const badToken = jwt.sign(
      { sub: '', sbi: 'SBI-123', grantCode: 'EGWA', grantVersion: '1.0.0', typ: 'lock' },
      APPLICATION_LOCK_TOKEN_SECRET,
      { issuer: 'grants-ui', audience: 'grants-backend' }
    )

    const res = await server.inject({
      method: 'GET',
      url: '/test',
      headers: { 'x-application-lock-owner': badToken }
    })

    expect(res.statusCode).toBe(401)
    expect(res.result.message).toBe('Missing user identity')
  })

  test('rejects lock token with invalid grant code', async () => {
    const badToken = jwt.sign(
      { sub: 'user-1', sbi: 'SBI-123', grantCode: '', grantVersion: '1.0.0', typ: 'lock' },
      APPLICATION_LOCK_TOKEN_SECRET,
      { issuer: 'grants-ui', audience: 'grants-backend' }
    )

    const res = await server.inject({
      method: 'GET',
      url: '/test',
      headers: { 'x-application-lock-owner': badToken }
    })

    expect(res.statusCode).toBe(400)
    expect(res.result.message).toBe('Missing grant code in lock token')
  })

  test('allows access when lock can be acquired', async () => {
    const token = createLockToken({
      sub: 'user-1',
      sbi: '123456789',
      grantCode: 'EGWA',
      grantVersion: '2.0.0'
    })

    const res = await server.inject({
      method: 'GET',
      url: '/test',
      headers: {
        'x-application-lock-owner': token
      }
    })

    expect(res.statusCode).toBe(200)
    expect(JSON.parse(res.payload)).toEqual({ ok: true })
  })

  test('allows a stage request within the lock scope', async () => {
    const res = await server.inject({
      method: 'POST',
      url: '/test',
      headers: { 'x-application-lock-owner': createLockToken() },
      payload: { sbi: '123456789', grantCode: 'EGWA', grantVersion: '1.0.0', stageRef: 'ABC-DEF-234-K7M' }
    })

    expect(res.statusCode).toBe(200)
  })

  test.each([
    ['sbi', '987654321'],
    ['grantCode', 'OTHER'],
    ['grantVersion', '2.0.0']
  ])('rejects a stage request with a different %s from the lock token', async (field, value) => {
    const res = await server.inject({
      method: 'POST',
      url: '/test',
      headers: { 'x-application-lock-owner': createLockToken() },
      payload: {
        sbi: '123456789',
        grantCode: 'EGWA',
        grantVersion: '1.0.0',
        stageRef: 'ABC-DEF-234-K7M',
        [field]: value
      }
    })

    expect(res.statusCode).toBe(403)
    expect(res.result.message).toBe('Application stage is outside the lock scope')
  })

  test('blocks access when lock is owned by another user', async () => {
    await acquireOrRefreshApplicationLock({
      grantCode: 'EGWA',
      grantVersion: '3.0.0',
      sbi: '123456789',
      ownerId: 'user-1'
    })

    const token = createLockToken({ sub: 'user-2', sbi: '123456789', grantCode: 'EGWA', grantVersion: '3.0.0' })

    const res = await server.inject({
      method: 'GET',
      url: '/test',
      headers: {
        'x-application-lock-owner': token
      }
    })

    expect(res.statusCode).toBe(423)
  })

  test('allows same user to refresh their own lock', async () => {
    await acquireOrRefreshApplicationLock({
      grantCode: 'EGWA',
      grantVersion: '4.0.0',
      sbi: '123456789',
      ownerId: 'user-1'
    })

    const token = createLockToken({ sub: 'user-1', sbi: '123456789', grantCode: 'EGWA', grantVersion: '4.0.0' })

    const res = await server.inject({
      method: 'GET',
      url: '/test',
      headers: {
        'x-application-lock-owner': token
      }
    })

    expect(res.statusCode).toBe(200)
  })
})
