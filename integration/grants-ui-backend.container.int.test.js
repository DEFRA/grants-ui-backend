import Wreck from '@hapi/wreck'
import {
  TEST_AUTH_TOKEN,
  TEST_ENCRYPTION_KEY,
  APPLICATION_LOCK_TOKEN_SECRET,
  ENCRYPTED_AUTH_JWT_SECRET
} from '../src/test-helpers/auth-constants.js'
import { MongoClient } from 'mongodb'
import { describe, it, expect, beforeAll, beforeEach } from '@jest/globals'
import crypto from 'crypto'
import jwt from 'jsonwebtoken'

let db
let apiUrl
let client

const encryptToken = (token, encryptionKey) => {
  const iv = crypto.randomBytes(12)
  const key = crypto.scryptSync(encryptionKey, 'salt', 32)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)

  let encrypted = cipher.update(token, 'utf8', 'base64')
  encrypted += cipher.final('base64')

  const authTag = cipher.getAuthTag()

  return `${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted}`
}

const createAuthHeader = () => {
  const encryptedToken = encryptToken(TEST_AUTH_TOKEN, TEST_ENCRYPTION_KEY)
  const credentials = Buffer.from(`${encryptedToken}`).toString('base64')
  return `Bearer ${credentials}`
}

const TEST_CONTACT_ID = 'auth-test-user'

const createLockToken = ({ sub, sbi, grantCode, grantVersion }) =>
  jwt.sign(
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

const createLockReleaseToken = ({ sub }) =>
  jwt.sign(
    {
      sub,
      typ: 'lock-release'
    },
    APPLICATION_LOCK_TOKEN_SECRET,
    {
      issuer: 'grants-ui',
      audience: 'grants-backend'
    }
  )

const createUserContextHeader = ({ crn, sbi }) => jwt.sign({ crn, sbi }, ENCRYPTED_AUTH_JWT_SECRET)

const seedDefinition = ({ grantCode, major, minor, patch, status = 'active', ...fields }) =>
  db.collection('config__form_definitions').insertOne({
    grantCode,
    id: `${grantCode}-${major}.${minor}.${patch}`,
    title: `${grantCode} form`,
    major,
    minor,
    patch,
    status,
    definition: { pages: [] },
    updatedAt: new Date(),
    ...fields
  })

beforeAll(async () => {
  process.env.GRANTS_UI_BACKEND_AUTH_TOKEN = TEST_AUTH_TOKEN
  process.env.GRANTS_UI_BACKEND_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY

  apiUrl = process.env.API_URL

  client = await MongoClient.connect(process.env.MONGO_URI)
  db = client.db()
})

afterAll(async () => {
  await client.close() // <- closes the Mongo connection
})

beforeEach(async () => {
  await db.collection('state__grant_application_state').deleteMany({})
  await db.collection('state__grant_application_locks').deleteMany({})
})

describe('POST /state', () => {
  it('creates a new state', async () => {
    const payload = {
      sbi: 'biz-1',
      grantCode: 'grant-1',
      grantVersion: '1.0.0',
      state: { step: 'start' }
    }

    const response = await Wreck.post(`${apiUrl}/state`, {
      json: true,
      payload,
      headers: {
        authorization: createAuthHeader(),
        'x-application-lock-owner': createLockToken({
          sub: TEST_CONTACT_ID,
          sbi: payload.sbi,
          grantCode: payload.grantCode,
          grantVersion: payload.grantVersion
        })
      }
    })

    expect(response.res.statusCode).toBe(201)
    expect(response.payload).toEqual({ success: true, created: true })

    const doc = await db.collection('state__grant_application_state').findOne({
      sbi: 'biz-1',
      grantCode: 'grant-1',
      grantVersion: '1.0.0'
    })
    expect(doc.state).toEqual({ step: 'start' })
  })

  it('updates an existing state', async () => {
    const payload = {
      sbi: 'biz-1',
      grantCode: 'grant-1',
      grantVersion: '1.0.0',
      state: { step: 'start' }
    }
    await db.collection('state__grant_application_state').insertOne({
      ...payload,
      createdAt: new Date(),
      updatedAt: new Date()
    })

    const response = await Wreck.post(`${apiUrl}/state`, {
      json: true,
      payload: {
        sbi: 'biz-1',
        grantCode: 'grant-1',
        grantVersion: '1.0.0',
        state: { step: 'middle' }
      },
      headers: {
        authorization: createAuthHeader(),
        'x-application-lock-owner': createLockToken({
          sub: TEST_CONTACT_ID,
          sbi: payload.sbi,
          grantCode: payload.grantCode,
          grantVersion: payload.grantVersion
        })
      }
    })

    expect(response.res.statusCode).toBe(200)
    expect(response.payload).toEqual({ success: true, updated: true })

    const doc = await db.collection('state__grant_application_state').findOne({
      sbi: 'biz-1',
      grantCode: 'grant-1',
      grantVersion: '1.0.0'
    })
    expect(doc.state).toEqual({ step: 'middle' })
  })

  it('records the start date a replacement application is given and keeps it on later saves', async () => {
    // A reopened application on a multi-application grant is a new document; it keeps the start date it is given.
    const grantCode = 'grant-multi'
    const sbi = 'biz-multi'
    await db.collection('config__form_definitions').deleteMany({ grantCode })
    await seedDefinition({ grantCode, major: 1, minor: 0, patch: 0, allowMultipleApplications: true })
    const originalStart = '2026-01-15T09:30:00.000Z'
    const replacementState = { $$__referenceNumber: 'REF-NEW', previousReferenceNumber: 'REF-OLD' }
    const save = (state, createdAt) =>
      Wreck.post(`${apiUrl}/state`, {
        json: true,
        payload: { sbi, grantCode, grantVersion: '1.0.0', state, ...(createdAt && { createdAt }) },
        headers: {
          authorization: createAuthHeader(),
          'x-application-lock-owner': createLockToken({ sub: TEST_CONTACT_ID, sbi, grantCode, grantVersion: '1.0.0' })
        }
      })
    const listApplications = async () => {
      const response = await Wreck.get(`${apiUrl}/applications?grantCode=${grantCode}`, {
        json: true,
        headers: {
          authorization: createAuthHeader(),
          'x-user-context': createUserContextHeader({ crn: 'crn-multi', sbi })
        }
      })
      return response.payload.applications
    }

    const replacement = await save({ ...replacementState, step: 'summary' }, originalStart)
    expect(replacement.res.statusCode).toBe(201)
    expect(await listApplications()).toEqual([
      expect.objectContaining({
        applicationRef: 'REF-NEW',
        previousReferenceNumber: 'REF-OLD',
        pinnedMajor: 1,
        createdAt: originalStart
      })
    ])

    const later = await save({ ...replacementState, step: 'declaration' })
    expect(later.res.statusCode).toBe(200)
    const resent = await save({ ...replacementState, step: 'declaration' }, '2026-03-01T00:00:00.000Z')
    expect(resent.res.statusCode).toBe(200)

    const [application] = await listApplications()
    expect(application.createdAt).toBe(originalStart)
    const doc = await db
      .collection('state__grant_application_state')
      .findOne({ sbi, grantCode, applicationRef: 'REF-NEW' })
    expect(doc.createdAt).toEqual(new Date(originalStart))
    expect(doc.state.step).toBe('declaration')
  })

  it('persists a multi-part semver grantVersion', async () => {
    const payload = {
      sbi: 'biz-1',
      grantCode: 'grant-1',
      grantVersion: '2.3.4',
      state: { step: 'start' }
    }

    const response = await Wreck.post(`${apiUrl}/state`, {
      json: true,
      payload,
      headers: {
        authorization: createAuthHeader(),
        'x-application-lock-owner': createLockToken({
          sub: TEST_CONTACT_ID,
          sbi: payload.sbi,
          grantCode: payload.grantCode,
          grantVersion: payload.grantVersion
        })
      }
    })

    expect(response.res.statusCode).toBe(201)
    expect(response.payload).toEqual({ success: true, created: true })

    const doc = await db.collection('state__grant_application_state').findOne({
      sbi: 'biz-1',
      grantCode: 'grant-1',
      grantVersion: '2.3.4'
    })
    expect(doc.state).toEqual({ step: 'start' })
    expect(doc.major).toBe(2)
    expect(doc.minor).toBe(3)
    expect(doc.patch).toBe(4)
  })

  it('coerces a legacy integer grantVersion to a semver string', async () => {
    const payload = {
      sbi: 'biz-1',
      grantCode: 'grant-1',
      grantVersion: 1,
      state: { step: 'start' }
    }

    const response = await Wreck.post(`${apiUrl}/state`, {
      json: true,
      payload,
      headers: {
        authorization: createAuthHeader(),
        'x-application-lock-owner': createLockToken({
          sub: TEST_CONTACT_ID,
          sbi: payload.sbi,
          grantCode: payload.grantCode,
          grantVersion: payload.grantVersion
        })
      }
    })

    expect(response.res.statusCode).toBe(201)
    expect(response.payload).toEqual({ success: true, created: true })

    // The legacy integer is normalised to a semver string before persistence.
    const doc = await db.collection('state__grant_application_state').findOne({
      sbi: 'biz-1',
      grantCode: 'grant-1',
      grantVersion: '1.0.0'
    })
    expect(doc).not.toBeNull()
    expect(doc.state).toEqual({ step: 'start' })

    const legacyDoc = await db.collection('state__grant_application_state').findOne({
      sbi: 'biz-1',
      grantCode: 'grant-1',
      grantVersion: 1
    })
    expect(legacyDoc).toBeNull()
  })

  it('rejects a non-semver grantVersion with a 400', async () => {
    const res = await Wreck.request('POST', `${apiUrl}/state`, {
      json: true,
      payload: {
        sbi: 'biz-1',
        grantCode: 'grant-1',
        grantVersion: 'not-a-version',
        state: { step: 'start' }
      },
      headers: {
        authorization: createAuthHeader(),
        'x-application-lock-owner': createLockToken({
          sub: TEST_CONTACT_ID,
          sbi: 'biz-1',
          grantCode: 'grant-1',
          grantVersion: '1.0.0'
        })
      },
      throwOnError: false
    })

    expect(res.statusCode).toBe(400)
  })
})

describe('GET /state', () => {
  it('retrieves state', async () => {
    const payload = {
      sbi: 'biz-1',
      grantCode: 'grant-1',
      grantVersion: '1.0.0',
      state: { step: 'start' }
    }
    await db.collection('state__grant_application_state').insertMany([
      {
        ...payload,
        createdAt: new Date(),
        updatedAt: new Date()
      }
    ])

    const qs = new URLSearchParams({
      sbi: 'biz-1',
      grantCode: 'grant-1'
    }).toString()

    const response = await Wreck.get(`${apiUrl}/state?${qs}`, {
      json: true,
      headers: {
        authorization: createAuthHeader(),
        'x-application-lock-owner': createLockToken({
          sub: TEST_CONTACT_ID,
          sbi: payload.sbi,
          grantCode: payload.grantCode,
          grantVersion: payload.grantVersion
        })
      }
    })

    expect(response.res.statusCode).toBe(200)
    expect(response.payload).toMatchObject({
      sbi: 'biz-1',
      grantCode: 'grant-1',
      grantVersion: '1.0.0',
      state: { step: 'start' }
    })
  })

  it('retrieves state for an explicit multi-part semver grantVersion', async () => {
    const payload = {
      sbi: 'biz-1',
      grantCode: 'grant-1',
      grantVersion: '2.3.4',
      state: { step: 'semver' }
    }
    await db.collection('state__grant_application_state').insertOne({
      ...payload,
      createdAt: new Date(),
      updatedAt: new Date()
    })

    const qs = new URLSearchParams({
      sbi: 'biz-1',
      grantCode: 'grant-1',
      grantVersion: '2.3.4'
    }).toString()

    const response = await Wreck.get(`${apiUrl}/state?${qs}`, {
      json: true,
      headers: {
        authorization: createAuthHeader(),
        'x-application-lock-owner': createLockToken({
          sub: TEST_CONTACT_ID,
          sbi: payload.sbi,
          grantCode: payload.grantCode,
          grantVersion: payload.grantVersion
        })
      }
    })

    expect(response.res.statusCode).toBe(200)
    expect(response.payload).toMatchObject({
      sbi: 'biz-1',
      grantCode: 'grant-1',
      grantVersion: '2.3.4',
      state: { step: 'semver' }
    })
  })

  it('retrieves state when the legacy integer grantVersion query param is supplied', async () => {
    const payload = {
      sbi: 'biz-1',
      grantCode: 'grant-1',
      grantVersion: '1.0.0',
      state: { step: 'legacy' }
    }
    await db.collection('state__grant_application_state').insertOne({
      ...payload,
      createdAt: new Date(),
      updatedAt: new Date()
    })

    // Legacy callers may still send grantVersion=1; it is coerced to '1.0.0'.
    const qs = new URLSearchParams({
      sbi: 'biz-1',
      grantCode: 'grant-1',
      grantVersion: '1'
    }).toString()

    const response = await Wreck.get(`${apiUrl}/state?${qs}`, {
      json: true,
      headers: {
        authorization: createAuthHeader(),
        'x-application-lock-owner': createLockToken({
          sub: TEST_CONTACT_ID,
          sbi: payload.sbi,
          grantCode: payload.grantCode,
          grantVersion: 1
        })
      }
    })

    expect(response.res.statusCode).toBe(200)
    expect(response.payload).toMatchObject({
      sbi: 'biz-1',
      grantCode: 'grant-1',
      grantVersion: '1.0.0',
      state: { step: 'legacy' }
    })
  })
})

describe('DELETE /state', () => {
  it('deletes state', async () => {
    const payload = {
      sbi: 'biz-1',
      grantCode: 'grant-1',
      grantVersion: '1.0.0',
      state: { step: 'start' }
    }
    await db.collection('state__grant_application_state').insertOne({
      ...payload,
      createdAt: new Date(),
      updatedAt: new Date()
    })

    const qs = new URLSearchParams({
      sbi: 'biz-1',
      grantCode: 'grant-1'
    }).toString()

    const response = await Wreck.delete(`${apiUrl}/state?${qs}`, {
      json: true,
      headers: {
        authorization: createAuthHeader(),
        'x-application-lock-owner': createLockToken({
          sub: TEST_CONTACT_ID,
          sbi: payload.sbi,
          grantCode: payload.grantCode,
          grantVersion: payload.grantVersion
        })
      }
    })

    expect(response.res.statusCode).toBe(200)
    expect(response.payload).toEqual({ success: true, deleted: true })

    const doc = await db.collection('state__grant_application_state').findOne({ sbi: 'biz-1' })
    expect(doc).toBeNull()
  })
})

describe('PATCH /state/{sbi}/{grantCode}', () => {
  it('patches applicationStatus on existing state', async () => {
    await db.collection('state__grant_application_state').insertOne({
      sbi: 'biz-1',
      grantCode: 'grant-1',
      grantVersion: '1.0.0',
      state: {
        applicationStatus: 'DRAFT'
      },
      createdAt: new Date(),
      updatedAt: new Date()
    })

    const response = await Wreck.patch(`${apiUrl}/state/biz-1/grant-1/1.0.0`, {
      json: true,
      payload: {
        state: {
          applicationStatus: 'SUBMITTED'
        }
      },
      headers: {
        authorization: createAuthHeader(),
        'x-application-lock-owner': createLockToken({
          sub: TEST_CONTACT_ID,
          sbi: 'biz-1',
          grantCode: 'grant-1',
          grantVersion: '1.0.0'
        })
      }
    })

    expect(response.res.statusCode).toBe(200)
    expect(response.payload).toEqual({ success: true, patched: true })

    const doc = await db.collection('state__grant_application_state').findOne({
      sbi: 'biz-1',
      grantCode: 'grant-1'
    })

    expect(doc.state.applicationStatus).toBe('SUBMITTED')
  })
})

describe('POST /state/with-definition', () => {
  const seedState = ({ sbi, grantCode, major, minor, patch }) =>
    db.collection('state__grant_application_state').insertOne({
      sbi,
      grantCode,
      grantVersion: `${major}.${minor}.${patch}`,
      pinnedMajor: major,
      major,
      minor,
      patch,
      state: { step: 'start' },
      createdAt: new Date(),
      updatedAt: new Date('2020-01-01T00:00:00.000Z')
    })

  beforeEach(async () => {
    await db.collection('config__form_definitions').deleteMany({})
  })

  it('returns the latest definition with state: null when no state exists', async () => {
    const sbi = 'biz-wd-1'
    const grantCode = 'wd-grant-1'
    await seedDefinition({ grantCode, major: 2, minor: 1, patch: 0 })

    const response = await Wreck.post(`${apiUrl}/state/with-definition`, {
      json: true,
      payload: { sbi, grantCode },
      headers: {
        authorization: createAuthHeader(),
        'x-application-lock-owner': createLockToken({
          sub: TEST_CONTACT_ID,
          sbi,
          grantCode,
          grantVersion: '2.1.0'
        })
      }
    })

    expect(response.res.statusCode).toBe(200)
    expect(response.payload.state).toBeNull()
    expect(response.payload.definition).toMatchObject({ grantCode, major: 2, minor: 1, patch: 0 })

    const stateDoc = await db.collection('state__grant_application_state').findOne({ sbi, grantCode })
    expect(stateDoc).toBeNull()
  })

  it('returns the stored state unchanged when the resolved version matches (read-only)', async () => {
    const sbi = 'biz-wd-2'
    const grantCode = 'wd-grant-2'
    await seedDefinition({ grantCode, major: 1, minor: 3, patch: 0 })
    await seedState({ sbi, grantCode, major: 1, minor: 3, patch: 0 })

    const response = await Wreck.post(`${apiUrl}/state/with-definition`, {
      json: true,
      payload: { sbi, grantCode },
      headers: {
        authorization: createAuthHeader(),
        'x-application-lock-owner': createLockToken({
          sub: TEST_CONTACT_ID,
          sbi,
          grantCode,
          grantVersion: '1.3.0'
        })
      }
    })

    expect(response.res.statusCode).toBe(200)
    expect(response.payload.state.grantVersion).toBe('1.3.0')
    expect(response.payload.definition).toMatchObject({ grantCode, major: 1, minor: 3, patch: 0 })

    // No write: grantVersion and the seeded updatedAt are untouched.
    const stateDoc = await db.collection('state__grant_application_state').findOne({ sbi, grantCode })
    expect(stateDoc.grantVersion).toBe('1.3.0')
    expect(new Date(stateDoc.updatedAt).toISOString()).toBe('2020-01-01T00:00:00.000Z')
  })

  it('upgrades the state and acquires the lock on the upgraded version when a newer version exists within the major', async () => {
    const sbi = 'biz-wd-3'
    const grantCode = 'wd-grant-3'
    await seedDefinition({ grantCode, major: 1, minor: 0, patch: 0 })
    await seedDefinition({ grantCode, major: 1, minor: 4, patch: 2 })
    await seedState({ sbi, grantCode, major: 1, minor: 0, patch: 0 })
    // Pre-existing lock on the old version that must be released after upgrade.
    await db.collection('state__grant_application_locks').insertOne({
      grantCode,
      grantVersion: '1.0.0',
      sbi,
      ownerId: TEST_CONTACT_ID,
      lockedAt: new Date(),
      expiresAt: new Date(Date.now() + 60000)
    })

    const response = await Wreck.post(`${apiUrl}/state/with-definition`, {
      json: true,
      payload: { sbi, grantCode },
      headers: {
        authorization: createAuthHeader(),
        'x-application-lock-owner': createLockToken({
          sub: TEST_CONTACT_ID,
          sbi,
          grantCode,
          grantVersion: '1.0.0'
        })
      }
    })

    expect(response.res.statusCode).toBe(200)
    expect(response.payload.state.grantVersion).toBe('1.4.2')
    expect(response.payload.definition).toMatchObject({ grantCode, major: 1, minor: 4, patch: 2 })

    // State version fields are upgraded.
    const stateDoc = await db.collection('state__grant_application_state').findOne({ sbi, grantCode })
    expect(stateDoc.grantVersion).toBe('1.4.2')
    expect(stateDoc.major).toBe(1)
    expect(stateDoc.minor).toBe(4)
    expect(stateDoc.patch).toBe(2)

    // The lock is acquired against the resolved (upgraded) version, not the
    // token's version, so it guards 1.4.2; the pre-existing 1.0.0 lock is
    // released best-effort after the upgrade, so none remains at 1.0.0.
    const heldLock = await db
      .collection('state__grant_application_locks')
      .findOne({ grantCode, sbi, ownerId: TEST_CONTACT_ID })
    expect(heldLock.grantVersion).toBe('1.4.2')
    const oldLock = await db
      .collection('state__grant_application_locks')
      .findOne({ grantCode, sbi, ownerId: TEST_CONTACT_ID, grantVersion: '1.0.0' })
    expect(oldLock).toBeNull()
  })

  it('succeeds on a cold start when the lock token carries no grantVersion (option A)', async () => {
    const sbi = 'biz-wd-cold'
    const grantCode = 'wd-grant-cold'
    await seedDefinition({ grantCode, major: 3, minor: 2, patch: 1 })

    // No grantVersion claim in the token: the endpoint resolves the version and
    // acquires the lock against it.
    const response = await Wreck.post(`${apiUrl}/state/with-definition`, {
      json: true,
      payload: { sbi, grantCode },
      headers: {
        authorization: createAuthHeader(),
        'x-application-lock-owner': createLockToken({
          sub: TEST_CONTACT_ID,
          sbi,
          grantCode
        })
      }
    })

    expect(response.res.statusCode).toBe(200)
    expect(response.payload.state).toBeNull()
    expect(response.payload.definition).toMatchObject({ grantCode, major: 3, minor: 2, patch: 1 })

    // The lock was acquired against the resolved version.
    const heldLock = await db
      .collection('state__grant_application_locks')
      .findOne({ grantCode, sbi, ownerId: TEST_CONTACT_ID })
    expect(heldLock.grantVersion).toBe('3.2.1')
  })

  it('returns 404 when no form definition is found', async () => {
    const sbi = 'biz-wd-4'
    const grantCode = 'wd-grant-4-no-def'

    const res = await Wreck.request('POST', `${apiUrl}/state/with-definition`, {
      json: true,
      payload: { sbi, grantCode },
      headers: {
        authorization: createAuthHeader(),
        'x-application-lock-owner': createLockToken({
          sub: TEST_CONTACT_ID,
          sbi,
          grantCode,
          grantVersion: '1.0.0'
        })
      },
      throwOnError: false
    })

    expect(res.statusCode).toBe(404)
  })

  it('returns 423 when the lock is held by another owner', async () => {
    const sbi = 'biz-wd-5'
    const grantCode = 'wd-grant-5'
    await seedDefinition({ grantCode, major: 1, minor: 0, patch: 0 })
    await db.collection('state__grant_application_locks').insertOne({
      grantCode,
      grantVersion: '1.0.0',
      sbi,
      ownerId: 'someone-else',
      lockedAt: new Date(),
      expiresAt: new Date(Date.now() + 60000)
    })

    const res = await Wreck.request('POST', `${apiUrl}/state/with-definition`, {
      json: true,
      payload: { sbi, grantCode },
      headers: {
        authorization: createAuthHeader(),
        'x-application-lock-owner': createLockToken({
          sub: TEST_CONTACT_ID,
          sbi,
          grantCode,
          grantVersion: '1.0.0'
        })
      },
      throwOnError: false
    })

    expect(res.statusCode).toBe(423)
  })

  it('returns 401 when the application lock token is missing', async () => {
    const res = await Wreck.request('POST', `${apiUrl}/state/with-definition`, {
      json: true,
      payload: { sbi: 'biz-wd-6', grantCode: 'wd-grant-6' },
      headers: {
        authorization: createAuthHeader()
      },
      throwOnError: false
    })

    expect(res.statusCode).toBe(401)
  })

  it('returns the stored state with no definition payload when includeDefinition is false', async () => {
    const sbi = 'biz-wd-state-only'
    const grantCode = 'wd-grant-state-only'
    // No definition is seeded: state-only mode must not resolve one.
    await seedState({ sbi, grantCode, major: 1, minor: 3, patch: 0 })

    const response = await Wreck.post(`${apiUrl}/state/with-definition`, {
      json: true,
      payload: { sbi, grantCode, includeDefinition: false },
      headers: {
        authorization: createAuthHeader(),
        'x-application-lock-owner': createLockToken({
          sub: TEST_CONTACT_ID,
          sbi,
          grantCode,
          grantVersion: '1.3.0'
        })
      }
    })

    expect(response.res.statusCode).toBe(200)
    expect(response.payload.state.grantVersion).toBe('1.3.0')
    expect(response.payload.upgraded).toBe(false)
    expect(response.payload.definition).toBeUndefined()

    // No version write occurred.
    const stateDoc = await db.collection('state__grant_application_state').findOne({ sbi, grantCode })
    expect(stateDoc.grantVersion).toBe('1.3.0')
    expect(new Date(stateDoc.updatedAt).toISOString()).toBe('2020-01-01T00:00:00.000Z')

    // The lock was acquired against the state's own version.
    const heldLock = await db
      .collection('state__grant_application_locks')
      .findOne({ grantCode, sbi, ownerId: TEST_CONTACT_ID })
    expect(heldLock.grantVersion).toBe('1.3.0')
  })

  it('returns 200 with state: null (not 404) when includeDefinition is false and no state or definition exists', async () => {
    const sbi = 'biz-wd-state-only-empty'
    const grantCode = 'wd-grant-state-only-empty'

    const response = await Wreck.post(`${apiUrl}/state/with-definition`, {
      json: true,
      payload: { sbi, grantCode, includeDefinition: false },
      headers: {
        authorization: createAuthHeader(),
        'x-application-lock-owner': createLockToken({
          sub: TEST_CONTACT_ID,
          sbi,
          grantCode
        })
      }
    })

    expect(response.res.statusCode).toBe(200)
    expect(response.payload.state).toBeNull()
    expect(response.payload.upgraded).toBe(false)
    expect(response.payload.definition).toBeUndefined()

    // No lock is acquired when there is no state to guard.
    const heldLock = await db.collection('state__grant_application_locks').findOne({ grantCode, sbi })
    expect(heldLock).toBeNull()
  })
})

describe('GET /definitions/{grantCode}', () => {
  const grantCode = 'def-grant'
  const getDefinition = (query = '') =>
    Wreck.get(`${apiUrl}/definitions/${grantCode}${query}`, {
      json: true,
      headers: { authorization: createAuthHeader() }
    })
  const getDefinitionStatus = async (query) =>
    (
      await Wreck.request('GET', `${apiUrl}/definitions/${grantCode}${query}`, {
        json: true,
        headers: { authorization: createAuthHeader() },
        throwOnError: false
      })
    ).statusCode

  beforeEach(async () => {
    await db.collection('config__form_definitions').deleteMany({})
    await seedDefinition({ grantCode, major: 1, minor: 2, patch: 0 })
    await seedDefinition({ grantCode, major: 1, minor: 4, patch: 1 })
    await seedDefinition({ grantCode, major: 1, minor: 5, patch: 0, status: 'draft' })
    await seedDefinition({ grantCode, major: 2, minor: 0, patch: 0 })
  })

  it('returns the latest active definition overall', async () => {
    const response = await getDefinition()
    expect(response.res.statusCode).toBe(200)
    expect(response.payload).toMatchObject({ grantCode, major: 2, minor: 0, patch: 0 })
  })

  it('returns the latest active definition within a major when asked, as an application pinned to it is served', async () => {
    const response = await getDefinition('?major=1')
    expect(response.res.statusCode).toBe(200)
    expect(response.payload).toMatchObject({ grantCode, major: 1, minor: 4, patch: 1 })
  })

  it('returns 404 for a major with no active definition and 400 for a major that is not a whole number', async () => {
    expect(await getDefinitionStatus('?major=3')).toBe(404)
    expect(await getDefinitionStatus('?major=one')).toBe(400)
  })
})

describe('GET /definitions/{grantCode}/{phaseCode}', () => {
  const grantCode = 'phase-grant'
  const getPhase = async (path) => {
    const res = await Wreck.request('GET', `${apiUrl}/definitions/${grantCode}/${path}`, {
      headers: { authorization: createAuthHeader() }
    })
    return { statusCode: res.statusCode, payload: await Wreck.read(res, { json: true }) }
  }

  beforeEach(async () => {
    await db.collection('config__form_definitions').deleteMany({})
    await seedDefinition({ grantCode, major: 1, minor: 0, patch: 0, phases: { 'phase-two': { name: 'two v1' } } })
    await seedDefinition({ grantCode, major: 2, minor: 0, patch: 0, phases: { 'phase-two': { name: 'two v2' } } })
  })

  it('returns the phase of the latest active definition, within a major when asked', async () => {
    expect(await getPhase('phase-two')).toMatchObject({
      statusCode: 200,
      payload: { grantCode, phaseCode: 'phase-two', major: 2, definition: { name: 'two v2' } }
    })
    expect(await getPhase('phase-two?major=1')).toMatchObject({
      statusCode: 200,
      payload: { major: 1, definition: { name: 'two v1' } }
    })
  })

  it('returns 404 for an unknown phase and for the default phase', async () => {
    expect((await getPhase('phase-three')).statusCode).toBe(404)
    expect((await getPhase(grantCode)).statusCode).toBe(404)
  })

  it('does not return phases with the default definition', async () => {
    const response = await Wreck.get(`${apiUrl}/definitions/${grantCode}`, {
      json: true,
      headers: { authorization: createAuthHeader() }
    })
    expect(response.payload).not.toHaveProperty('phases')
  })
})

describe('DELETE /admin/application-lock', () => {
  it('removes a specific application lock', async () => {
    await db.collection('state__grant_application_locks').insertOne({
      sbi: 'biz-1',
      grantCode: 'grant-1',
      grantVersion: '1.0.0',
      ownerId: TEST_CONTACT_ID,
      lockedAt: new Date(),
      expiresAt: new Date(Date.now() + 60000)
    })

    const qs = new URLSearchParams({
      sbi: 'biz-1',
      ownerId: TEST_CONTACT_ID,
      grantCode: 'grant-1',
      grantVersion: '1.0.0'
    }).toString()

    const response = await Wreck.delete(`${apiUrl}/admin/application-lock?${qs}`, {
      json: true,
      headers: {
        authorization: createAuthHeader()
      }
    })

    expect(response.res.statusCode).toBe(200)
    expect(response.payload).toEqual({
      success: true,
      released: true
    })

    const lock = await db.collection('state__grant_application_locks').findOne({ sbi: 'biz-1' })

    expect(lock).toBeNull()
  })
})

describe('DELETE /application-locks', () => {
  it('releases all locks for an owner', async () => {
    await db.collection('state__grant_application_locks').insertMany([
      {
        sbi: 'biz-1',
        grantCode: 'grant-1',
        grantVersion: '1.0.0',
        ownerId: TEST_CONTACT_ID,
        lockedAt: new Date(),
        expiresAt: new Date(Date.now() + 60000)
      },
      {
        sbi: 'biz-2',
        grantCode: 'grant-2',
        grantVersion: '1.0.0',
        ownerId: TEST_CONTACT_ID,
        lockedAt: new Date(),
        expiresAt: new Date(Date.now() + 60000)
      }
    ])

    const response = await Wreck.delete(`${apiUrl}/application-locks`, {
      json: true,
      headers: {
        authorization: createAuthHeader(),
        'x-application-lock-release': createLockReleaseToken({
          sub: TEST_CONTACT_ID
        })
      }
    })

    expect(response.res.statusCode).toBe(200)
    expect(response.payload).toEqual({
      success: true,
      deletedCount: 2
    })

    const remaining = await db.collection('state__grant_application_locks').find({ ownerId: TEST_CONTACT_ID }).toArray()

    expect(remaining).toHaveLength(0)
  })
})

describe('GET /submissions', () => {
  it('returns submissions ordered by submittedAt desc', async () => {
    const sbi = crypto.randomUUID()
    const crn1 = crypto.randomUUID()
    const crn2 = crypto.randomUUID()
    const crn3 = crypto.randomUUID()
    const grantCode = 'test-grant'
    const grantVersion = '1.0.0'

    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
    const twoDaysAgo = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString()
    const threeDaysAgo = new Date(Date.now() - 72 * 60 * 60 * 1000).toISOString()

    await db.collection('state__grant_application_submissions').insertMany([
      {
        sbi,
        crn: crn1,
        grantCode,
        grantVersion,
        referenceNumber: crypto.randomUUID(),
        submittedAt: threeDaysAgo
      },
      {
        sbi,
        crn: crn3,
        grantCode,
        grantVersion,
        referenceNumber: crypto.randomUUID(),
        submittedAt: oneDayAgo
      },
      {
        sbi,
        crn: crn2,
        grantCode,
        grantVersion,
        referenceNumber: crypto.randomUUID(),
        submittedAt: twoDaysAgo
      }
    ])

    const qs = new URLSearchParams({
      sbi,
      grantCode
    }).toString()

    const response = await Wreck.get(`${apiUrl}/submissions?${qs}`, {
      json: true,
      headers: {
        authorization: createAuthHeader()
      }
    })

    expect(response.res.statusCode).toBe(200)
    expect(response.payload).toHaveLength(3)

    expect(response.payload[0].crn).toBe(crn3)
    expect(response.payload[1].crn).toBe(crn2)
    expect(response.payload[2].crn).toBe(crn1)
  })

  it('returns empty array when no submissions exist', async () => {
    const qs = new URLSearchParams({
      sbi: crypto.randomUUID(),
      grantCode: 'test-grant'
    }).toString()

    const response = await Wreck.get(`${apiUrl}/submissions?${qs}`, {
      json: true,
      headers: {
        authorization: createAuthHeader()
      }
    })

    expect(response.res.statusCode).toBe(200)
    expect(response.payload).toEqual([])
  })

  it('returns 401 when authorization header is missing', async () => {
    const response = await Wreck.request('GET', `${apiUrl}/submissions?sbi=123&grantCode=test-grant`, {
      json: true,
      throwOnError: false
    })

    expect(response.statusCode).toBe(401)
  })

  it('returns 400 when required query params are missing', async () => {
    const response = await Wreck.request('GET', `${apiUrl}/submissions?sbi=123`, {
      json: true,
      headers: {
        authorization: createAuthHeader()
      },
      throwOnError: false
    })

    expect(response.statusCode).toBe(400)
  })

  it('returns expected observability headers', async () => {
    const response = await Wreck.get(`${apiUrl}/submissions?sbi=${crypto.randomUUID()}&grantCode=test-grant`, {
      json: true,
      headers: {
        authorization: createAuthHeader()
      }
    })

    expect(response.res.statusCode).toBe(200)
    expect(response.res.headers['content-type']).toBe('application/json; charset=utf-8')
    expect(response.res.headers['cache-control']).toBe('no-cache')
  })
})

describe('POST /submissions', () => {
  it('creates a new submission', async () => {
    const payload = {
      sbi: 'biz-1',
      crn: crypto.randomUUID(),
      grantCode: 'test-grant',
      grantVersion: '1.0.0',
      referenceNumber: crypto.randomUUID(),
      submittedAt: new Date().toISOString()
    }

    const response = await Wreck.post(`${apiUrl}/submissions`, {
      json: true,
      payload,
      headers: {
        authorization: createAuthHeader(),
        'x-application-lock-owner': createLockToken({
          sub: TEST_CONTACT_ID,
          sbi: payload.sbi,
          grantCode: payload.grantCode,
          grantVersion: payload.grantVersion
        })
      }
    })

    expect(response.res.statusCode).toBe(201)
    expect(response.payload).toEqual({ success: true, created: true })
  })

  it('returns expected observability headers', async () => {
    const payload = {
      sbi: crypto.randomUUID(),
      crn: crypto.randomUUID(),
      grantCode: 'test-grant',
      grantVersion: '1.0.0',
      referenceNumber: crypto.randomUUID(),
      submittedAt: new Date().toISOString()
    }
    const response = await Wreck.post(`${apiUrl}/submissions`, {
      json: true,
      payload,
      headers: {
        authorization: createAuthHeader(),
        'x-application-lock-owner': createLockToken({
          sub: TEST_CONTACT_ID,
          sbi: payload.sbi,
          grantCode: payload.grantCode,
          grantVersion: payload.grantVersion
        })
      }
    })

    expect(response.res.statusCode).toBe(201)
    expect(response.res.headers['content-type']).toBe('application/json; charset=utf-8')
    expect(response.res.headers['cache-control']).toBe('no-cache')
  })

  it('returns 401 when application lock token is missing', async () => {
    const payload = {
      sbi: crypto.randomUUID(),
      crn: crypto.randomUUID(),
      grantCode: 'test-grant',
      grantVersion: '1.0.0',
      referenceNumber: crypto.randomUUID(),
      submittedAt: new Date().toISOString()
    }

    const res = await Wreck.request('POST', `${apiUrl}/submissions`, {
      payload: JSON.stringify(payload),
      headers: {
        authorization: createAuthHeader()
      },
      throwOnError: false
    })

    expect(res.statusCode).toBe(401)
  })

  it('returns 401 when authorization header is missing', async () => {
    const response = await Wreck.request('POST', `${apiUrl}/submissions`, {
      json: true,
      payload: {
        sbi: crypto.randomUUID()
      },
      throwOnError: false
    })

    expect(response.statusCode).toBe(401)
  })

  it('returns 400 for invalid payload', async () => {
    const response = await Wreck.request('POST', `${apiUrl}/submissions`, {
      json: true,
      payload: {
        invalid: 'payload'
      },
      headers: {
        authorization: createAuthHeader()
      },
      throwOnError: false
    })

    expect(response.statusCode).toBe(400)
  })
})

describe('GET /allowlist/grants', () => {
  beforeEach(async () => {
    await db.collection('config__allowlist_entries').deleteMany({})
    await db.collection('config__form_definitions').deleteMany({})
  })

  it('returns grants where the user matches the allowlist', async () => {
    await db.collection('config__form_definitions').insertOne({
      grantCode: 'woodland',
      title: 'Woodland Management Plan',
      description: 'A woodland grant.',
      status: 'active',
      major: 1,
      minor: 0,
      patch: 0,
      createdAt: new Date(),
      updatedAt: new Date()
    })
    await db.collection('config__allowlist_entries').insertMany([
      { grantCode: 'woodland', env: 'local', type: 'crn', value: '9000000901', updatedAt: new Date() },
      { grantCode: 'woodland', env: 'local', type: 'sbi', value: '800000901', updatedAt: new Date() }
    ])

    const response = await Wreck.get(`${apiUrl}/allowlist/grants`, {
      json: true,
      headers: {
        authorization: createAuthHeader(),
        'x-user-context': createUserContextHeader({ crn: '9000000901', sbi: '800000901' })
      }
    })

    expect(response.res.statusCode).toBe(200)
    expect(response.payload.grants).toHaveLength(1)
    expect(response.payload.grants[0].code).toBe('woodland')
  })

  it('returns empty grants when user is not on the allowlist', async () => {
    await db.collection('config__form_definitions').insertOne({
      grantCode: 'woodland',
      title: 'Woodland Management Plan',
      description: 'A woodland grant.',
      status: 'active',
      major: 1,
      minor: 0,
      patch: 0,
      createdAt: new Date(),
      updatedAt: new Date()
    })
    await db.collection('config__allowlist_entries').insertMany([
      { grantCode: 'woodland', env: 'local', type: 'crn', value: '9000000901', updatedAt: new Date() },
      { grantCode: 'woodland', env: 'local', type: 'sbi', value: '800000901', updatedAt: new Date() }
    ])

    const response = await Wreck.get(`${apiUrl}/allowlist/grants`, {
      json: true,
      headers: {
        authorization: createAuthHeader(),
        'x-user-context': createUserContextHeader({ crn: '9999999999', sbi: '999999999' })
      }
    })

    expect(response.res.statusCode).toBe(200)
    expect(response.payload.grants).toHaveLength(0)
  })

  it('returns all grants when allowAll is true', async () => {
    await db.collection('config__form_definitions').insertOne({
      grantCode: 'woodland',
      title: 'Woodland Management Plan',
      description: 'A woodland grant.',
      status: 'active',
      major: 1,
      minor: 0,
      patch: 0,
      createdAt: new Date(),
      updatedAt: new Date()
    })
    await db.collection('config__allowlist_entries').insertOne({
      grantCode: 'woodland',
      env: 'local',
      type: 'allowAll',
      value: 'true',
      updatedAt: new Date()
    })

    const response = await Wreck.get(`${apiUrl}/allowlist/grants`, {
      json: true,
      headers: {
        authorization: createAuthHeader(),
        'x-user-context': createUserContextHeader({ crn: 'any-crn', sbi: 'any-sbi' })
      }
    })

    expect(response.res.statusCode).toBe(200)
    expect(response.payload.grants).toHaveLength(1)
    expect(response.payload.grants[0].code).toBe('woodland')
  })

  it('returns 401 when x-user-context is missing', async () => {
    const response = await Wreck.request('GET', `${apiUrl}/allowlist/grants`, {
      json: true,
      headers: { authorization: createAuthHeader() },
      throwOnError: false
    })

    expect(response.statusCode).toBe(401)
  })

  it('returns 401 when authorization header is missing', async () => {
    const response = await Wreck.request('GET', `${apiUrl}/allowlist/grants`, {
      json: true,
      throwOnError: false
    })

    expect(response.statusCode).toBe(401)
  })
})

describe('GET /documentation', () => {
  it('serves the Swagger UI page', async () => {
    const response = await Wreck.get(`${apiUrl}/documentation`, {
      headers: { accept: 'text/html' }
    })

    expect(response.res.statusCode).toBe(200)
    expect(response.res.headers['content-type']).toContain('text/html')
  })

  it('serves the OpenAPI spec', async () => {
    const response = await Wreck.get(`${apiUrl}/swagger.json`, { json: true })

    expect(response.res.statusCode).toBe(200)
    expect(response.res.headers['content-type']).toContain('application/json')
    expect(response.payload.openapi).toBe('3.1.0')
  })
})

describe('Observability', () => {
  it('returns successful health response', async () => {
    const response = await Wreck.get(`${apiUrl}/health`, {
      json: true
    })

    expect(response.res.statusCode).toBe(200)
    expect(response.res.headers['content-type']).toContain('application/json')
    expect(response.res.headers['cache-control']).toBe('no-cache')
    expect(response.payload).toEqual({ message: 'success' })
  })

  if (process.env.ENVIRONMENT) {
    it('echoes X-cdp-request-id back in the response', async () => {
      const traceId = crypto.randomUUID().replace(/-/g, '').toLowerCase()

      const response = await Wreck.post(`${apiUrl}/state`, {
        json: true,
        payload: {
          sbi: 'trace-test',
          grantCode: 'trace-grant',
          grantVersion: '1.0.0',
          state: {}
        },
        headers: {
          authorization: createAuthHeader(),
          'x-cdp-request-id': traceId,
          'x-application-lock-owner': createLockToken({
            sub: TEST_CONTACT_ID,
            sbi: 'trace-test',
            grantCode: 'trace-grant',
            grantVersion: '1.0.0'
          })
        }
      })

      expect(response.res.statusCode).toBe(201)
      expect(response.res.headers['x-cdp-request-id']).toBe(traceId)
    })
  }
})
