/**
 * Integration tests for phase state: state saved with a `phaseCode` belongs to that phase of
 * the grant, kept apart from the default phase's state and from every other phase's state.
 *
 * Exercises the service against the real repositories and the in-memory Mongo instance, with
 * the state indexes built by the migrations, so the uniqueness rules are verified as well.
 */
import { MongoClient } from 'mongodb'
import { initStateRepository } from './state.repository.js'
import { initConfigRepository } from '../config/config.repository.js'
import {
  listApplications,
  saveApplicationState,
  getApplicationState,
  getStateWithFormDefinition,
  patchApplicationState,
  deleteApplicationState
} from './state.service.js'
import { up as upMultiApplicationIndexes } from '~/migrations/state/20260924000000-multi-application-indexes.js'
import { up as upLookupIndex } from '~/migrations/state/20260930000000-add-application-lookup-index.js'
import { up as upPhaseStateIndexes } from '~/migrations/state/20261211000000-phase-state-indexes.js'

const STATE_COLLECTION = 'state__grant_application_state'
const CONFIG_COLLECTION = 'config__form_definitions'
const APPLICATION_REF_FIELD = '$$__referenceNumber'

const sbi = 'phase-business'
const grantCode = 'phase-grant'
const grantVersion = '1.0.0'
const ownerId = 'phase-owner'
const PHASE_TWO = 'phase-two'
const PHASE_THREE = 'phase-three'
const ORIGINAL_REF = 'REF-ORIGINAL'

describe('phase state', () => {
  let connection
  let db

  const stateDocuments = () => db.collection(STATE_COLLECTION).find({}).toArray()

  const saveDefault = (state = { answer: 'default' }) => saveApplicationState({ sbi, grantCode, grantVersion, state })

  const savePhase = (phaseCode, state = { answer: phaseCode }) =>
    saveApplicationState({ sbi, grantCode, grantVersion, state, phaseCode, originalApplicationRef: ORIGINAL_REF })

  async function insertDefinition({ major = 1, minor = 0, patch = 0, allowMultipleApplications = false, phases }) {
    await db.collection(CONFIG_COLLECTION).insertOne({
      grantCode,
      status: 'active',
      major,
      minor,
      patch,
      allowMultipleApplications,
      definition: { name: `default ${major}.${minor}.${patch}` },
      phases: phases ?? { [PHASE_TWO]: { name: `${PHASE_TWO} ${major}.${minor}.${patch}` } },
      updatedAt: new Date()
    })
  }

  beforeAll(async () => {
    connection = await MongoClient.connect(process.env.MONGO_URI)
    db = connection.db('phase-state-test')
    initStateRepository(db)
    initConfigRepository(db)
    await db
      .collection(STATE_COLLECTION)
      .drop()
      .catch(() => {})
    await upMultiApplicationIndexes(db)
    await upLookupIndex(db)
    await upPhaseStateIndexes(db)
  })

  afterAll(async () => {
    await connection.close()
  })

  beforeEach(async () => {
    await db.collection(STATE_COLLECTION).deleteMany({})
    await db.collection(CONFIG_COLLECTION).deleteMany({})
    await db.collection('state__grant_application_locks').deleteMany({})
    await insertDefinition({})
  })

  describe('saving and retrieving', () => {
    test('keeps the default phase and each phase in their own documents', async () => {
      await saveDefault()
      await savePhase(PHASE_TWO)
      await savePhase(PHASE_THREE)

      const get = (phaseCode) => getApplicationState({ sbi, grantCode, grantVersion, phaseCode })

      expect(await get()).toMatchObject({ state: { answer: 'default' } })
      expect(await get(PHASE_TWO)).toMatchObject({ phaseCode: PHASE_TWO, state: { answer: PHASE_TWO } })
      expect(await get(PHASE_THREE)).toMatchObject({ phaseCode: PHASE_THREE, state: { answer: PHASE_THREE } })
      expect(await get('phase-four')).toBeNull()
      expect(await stateDocuments()).toHaveLength(3)
    })

    test('stores phase state with its originalApplicationRef, and default-phase state with neither field', async () => {
      await saveDefault()
      await savePhase(PHASE_TWO)

      const defaultState = await getApplicationState({ sbi, grantCode, grantVersion })
      expect(defaultState).not.toHaveProperty('phaseCode')
      expect(defaultState).not.toHaveProperty('originalApplicationRef')
      expect(await getApplicationState({ sbi, grantCode, grantVersion, phaseCode: PHASE_TWO })).toMatchObject({
        phaseCode: PHASE_TWO,
        originalApplicationRef: ORIGINAL_REF
      })
    })

    test('updates a phase in place on later saves', async () => {
      await savePhase(PHASE_TWO)

      expect(await savePhase(PHASE_TWO, { answer: 'changed' })).toMatchObject({ upsertedCount: 0, modifiedCount: 1 })
      expect(await stateDocuments()).toEqual([expect.objectContaining({ state: { answer: 'changed' } })])
    })

    test('does not count phase state as another application of a single-application grant', async () => {
      await saveDefault()
      await savePhase(PHASE_TWO)

      // Counted together, two documents would switch the SBI to reference-keyed saves, which need a reference.
      await expect(saveDefault({ answer: 'again' })).resolves.toMatchObject({ modifiedCount: 1 })
      await expect(savePhase(PHASE_TWO, { answer: 'again' })).resolves.toMatchObject({ modifiedCount: 1 })
    })

    test('keeps a phase apart from the default phase under the same reference on a multi-application grant', async () => {
      await db.collection(CONFIG_COLLECTION).deleteMany({})
      await insertDefinition({ allowMultipleApplications: true })
      const state = { [APPLICATION_REF_FIELD]: 'REF-1' }

      await saveDefault({ ...state, answer: 'default' })
      await savePhase(PHASE_TWO, { ...state, answer: PHASE_TWO })

      const get = (phaseCode) =>
        getApplicationState({ sbi, grantCode, grantVersion, applicationRef: 'REF-1', phaseCode })
      expect(await get()).toMatchObject({ state: { answer: 'default' } })
      expect(await get(PHASE_TWO)).toMatchObject({ phaseCode: PHASE_TWO, state: { answer: PHASE_TWO } })
    })
  })

  describe('deleting and patching', () => {
    beforeEach(async () => {
      await saveDefault()
      await savePhase(PHASE_TWO)
    })

    test('deletes only the default phase when no phaseCode is given', async () => {
      await expect(deleteApplicationState({ sbi, grantCode, grantVersion })).resolves.not.toHaveProperty('phaseCode')

      expect(await stateDocuments()).toEqual([expect.objectContaining({ phaseCode: PHASE_TWO })])
    })

    test('deletes only the given phase', async () => {
      await expect(
        deleteApplicationState({ sbi, grantCode, grantVersion, phaseCode: PHASE_TWO })
      ).resolves.toMatchObject({
        phaseCode: PHASE_TWO
      })

      expect(await stateDocuments()).toEqual([expect.not.objectContaining({ phaseCode: expect.anything() })])
    })

    test('patches only the given phase', async () => {
      await patchApplicationState({
        sbi,
        grantCode,
        grantVersion,
        applicationStatus: 'SUBMITTED',
        phaseCode: PHASE_TWO
      })

      expect(await getApplicationState({ sbi, grantCode, grantVersion })).toMatchObject({
        state: { answer: 'default' }
      })
      expect(await getApplicationState({ sbi, grantCode, grantVersion, phaseCode: PHASE_TWO })).toMatchObject({
        state: { applicationStatus: 'SUBMITTED' }
      })
    })

    test('patches only the default phase when no phaseCode is given', async () => {
      await patchApplicationState({ sbi, grantCode, grantVersion, applicationStatus: 'SUBMITTED' })

      expect(await getApplicationState({ sbi, grantCode, grantVersion, phaseCode: PHASE_TWO })).toMatchObject({
        state: { answer: PHASE_TWO }
      })
    })
  })

  describe('getStateWithFormDefinition', () => {
    test('serves the latest phase definition with no state when only the default phase has state', async () => {
      await saveDefault()

      const result = await getStateWithFormDefinition({ sbi, grantCode, ownerId, phaseCode: PHASE_TWO })

      expect(result).toMatchObject({
        definition: { phaseCode: PHASE_TWO, definition: { name: `${PHASE_TWO} 1.0.0` } },
        state: null,
        upgraded: false
      })
    })

    test('serves the phase state with its phase definition, and the default phase with its own', async () => {
      await saveDefault()
      await savePhase(PHASE_TWO)

      expect(await getStateWithFormDefinition({ sbi, grantCode, ownerId, phaseCode: PHASE_TWO })).toMatchObject({
        definition: { definition: { name: `${PHASE_TWO} 1.0.0` } },
        state: { phaseCode: PHASE_TWO, state: { answer: PHASE_TWO } }
      })
      const defaultResult = await getStateWithFormDefinition({ sbi, grantCode, ownerId })
      expect(defaultResult).toMatchObject({ definition: { definition: { name: 'default 1.0.0' } } })
      expect(defaultResult.state).toMatchObject({ state: { answer: 'default' } })
      expect(defaultResult.state).not.toHaveProperty('phaseCode')
    })

    test('upgrades the phase state without touching the default phase', async () => {
      await saveDefault()
      await savePhase(PHASE_TWO)
      await insertDefinition({ minor: 1 })

      expect(await getStateWithFormDefinition({ sbi, grantCode, ownerId, phaseCode: PHASE_TWO })).toMatchObject({
        definition: { definition: { name: `${PHASE_TWO} 1.1.0` } },
        state: { phaseCode: PHASE_TWO, grantVersion: '1.1.0' },
        upgraded: true
      })
      expect(await getApplicationState({ sbi, grantCode, grantVersion })).toMatchObject({
        state: { answer: 'default' }
      })
    })

    test('returns null when the latest definition has no such phase', async () => {
      expect(await getStateWithFormDefinition({ sbi, grantCode, ownerId, phaseCode: PHASE_THREE })).toBeNull()
    })

    test('returns only the phase state when the definition is not wanted', async () => {
      await saveDefault()

      expect(
        await getStateWithFormDefinition({ sbi, grantCode, ownerId, includeDefinition: false, phaseCode: PHASE_TWO })
      ).toEqual({ state: null, upgraded: false })
    })
  })

  test('lists default-phase and phase applications, each with its phaseCode and originalApplicationRef', async () => {
    await saveDefault()
    await savePhase(PHASE_TWO)

    const applications = await listApplications({ sbi, grantCode })

    expect(applications).toHaveLength(2)
    expect(applications).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ phaseCode: null, originalApplicationRef: null }),
        expect.objectContaining({ phaseCode: PHASE_TWO, originalApplicationRef: ORIGINAL_REF })
      ])
    )
  })
})
