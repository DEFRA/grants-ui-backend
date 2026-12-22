import { Collection, MongoClient, ReadPreference } from 'mongodb'
import { up as createStageIndex } from '~/migrations/state/20261214000000-add-application-stage-index.js'
import { initConfigRepository, upsertDefinition } from '../config/config.repository.js'
import { initStateRepository } from './state.repository.js'
import {
  deleteApplicationState,
  getStateWithFormDefinition,
  listApplications,
  purgeApplications,
  resetApplicationStage,
  saveApplicationState
} from './state.service.js'

const sbi = 'test-business'
const grantCode = 'multi-stage-grant'
const grantVersion = '1.0.0'
const ownerId = 'test-user'
const applicationRef = 'EXAMPLE-ABC-123'
const stageCode = 'supporting-evidence'
const defaultDefinition = { name: 'Default application' }
const stageDefinition = { name: 'Supporting evidence' }
const scope = { sbi, grantCode, ownerId }
const stageEntry = { ...scope, applicationRef, stageCode }
const STAGES_COLLECTION = 'state__grant_application_stages'

describe('application stages', () => {
  let connection
  let db

  beforeAll(async () => {
    connection = await MongoClient.connect(process.env.MONGO_URI, {
      readPreference: ReadPreference.secondaryPreferred
    })
    db = connection.db('application-stage-tests')
    initStateRepository(db)
    initConfigRepository(db)
    await createStageIndex(db)
  })

  beforeEach(async () => {
    for (const collection of await db.collections()) {
      await collection.deleteMany({})
    }
    await upsertDefinition({
      grantCode,
      major: 1,
      minor: 0,
      patch: 0,
      status: 'active',
      allowMultipleApplications: true,
      definition: defaultDefinition,
      stages: { [stageCode]: stageDefinition, interview: { name: 'Interview' } },
      updatedAt: new Date()
    })
    await saveApplicationState({
      sbi,
      grantCode,
      grantVersion,
      state: { $$__referenceNumber: applicationRef, answer: 'default answer' }
    })
  })

  afterAll(async () => {
    await connection?.close()
  })

  test('opens, saves and resolves a stage by its own reference while preserving the default application', async () => {
    const [opened, concurrent] = await Promise.all([
      getStateWithFormDefinition(stageEntry),
      getStateWithFormDefinition(stageEntry)
    ])
    const { stageRef } = opened.state
    expect(concurrent.state.stageRef).toBe(stageRef)
    expect(stageRef).toMatch(/^EXAMPLE-ABC-123-[ABCDEFHJKLMNPRSTUVWXYZ23456789]{3}$/)
    expect(opened.definition.definition).toEqual(stageDefinition)
    expect(opened.definition.allowMultipleApplications).toBe(true)
    expect(opened.state.originalApplicationRef).toBe(applicationRef)
    expect(opened.state.state).toEqual({ $$__referenceNumber: stageRef })

    await saveApplicationState({ sbi, grantCode, grantVersion, stageRef, state: { answer: 'stage answer' } })

    const resumed = await getStateWithFormDefinition({ ...scope, stageRef })
    expect(resumed.definition.definition).toEqual(stageDefinition)
    expect(resumed.definition.allowMultipleApplications).toBe(true)
    expect(resumed.state.state).toEqual({ $$__referenceNumber: stageRef, answer: 'stage answer' })
    expect((await getStateWithFormDefinition(stageEntry)).state.stageRef).toBe(stageRef)

    const original = await getStateWithFormDefinition({ ...scope, applicationRef })
    expect(original.definition.definition).toEqual(defaultDefinition)
    expect(original.state.state.answer).toBe('default answer')
    expect((await listApplications(scope)).map((application) => application.applicationRef)).toEqual([applicationRef])
  })

  test('a stage removed from the latest active version cannot be opened', async () => {
    const {
      state: { stageRef }
    } = await getStateWithFormDefinition(stageEntry)

    await upsertDefinition({
      grantCode,
      major: 1,
      minor: 1,
      patch: 0,
      status: 'active',
      allowMultipleApplications: true,
      definition: defaultDefinition,
      stages: { interview: { name: 'Interview' } },
      updatedAt: new Date()
    })

    expect(await getStateWithFormDefinition(stageEntry)).toBeNull()
    expect(await getStateWithFormDefinition({ ...scope, stageRef })).toBeNull()
  })

  test('preserves stage answers but prevents access after the original application is purged', async () => {
    const {
      state: { stageRef }
    } = await getStateWithFormDefinition(stageEntry)
    await saveApplicationState({ sbi, grantCode, grantVersion, stageRef, state: { answer: 'saved' } })

    await purgeApplications({ grantCode, versionRule: grantVersion })

    expect(await getStateWithFormDefinition(stageEntry)).toBeNull()
    expect(await getStateWithFormDefinition({ ...scope, stageRef })).toBeNull()
    await expect(
      saveApplicationState({ sbi, grantCode, grantVersion, stageRef, state: { answer: 'replacement' } })
    ).rejects.toMatchObject({ message: 'Original application not found', output: { statusCode: 404 } })
    const savedStage = await db.collection(STAGES_COLLECTION).findOne({ stageRef })
    expect(savedStage.state.answer).toBe('saved')
  })

  test('hard-deletes every stage belonging to the selected application only', async () => {
    const { stageRef } = (await getStateWithFormDefinition(stageEntry)).state
    await getStateWithFormDefinition({ ...stageEntry, stageCode: 'interview' })
    const otherRef = 'EXAMPLE-XYZ-456'
    await saveApplicationState({ sbi, grantCode, grantVersion, state: { $$__referenceNumber: otherRef } })
    const otherStage = (await getStateWithFormDefinition({ ...stageEntry, applicationRef: otherRef })).state.stageRef

    await deleteApplicationState({ sbi, grantCode, grantVersion, applicationRef })

    expect(await db.collection(STAGES_COLLECTION).countDocuments({ sbi, grantCode })).toBe(1)
    expect(await getStateWithFormDefinition(stageEntry)).toBeNull()
    expect(await getStateWithFormDefinition({ ...scope, stageRef })).toBeNull()
    expect(await getStateWithFormDefinition({ ...scope, stageRef: otherStage })).not.toBeNull()
  })

  test('does not leave an orphan when a hard delete races with stage creation', async () => {
    const [opening, deleting] = await Promise.allSettled([
      getStateWithFormDefinition(stageEntry),
      deleteApplicationState({ sbi, grantCode, grantVersion, applicationRef })
    ])

    expect(deleting).toMatchObject({ status: 'fulfilled', value: { applicationRef } })
    if (opening.status === 'rejected') {
      expect(opening.reason).toMatchObject({ output: { statusCode: 409 } })
    }
    expect(await db.collection(STAGES_COLLECTION).countDocuments({ sbi, grantCode })).toBe(0)
  })

  test('keeps the original application when deleting its stages fails', async () => {
    const { stageRef } = (await getStateWithFormDefinition(stageEntry)).state
    const deleteStages = jest.spyOn(Collection.prototype, 'deleteMany').mockRejectedValueOnce(new Error('DB failed'))
    try {
      await expect(deleteApplicationState({ sbi, grantCode, grantVersion, applicationRef })).rejects.toThrow(
        'DB failed'
      )
    } finally {
      deleteStages.mockRestore()
    }

    expect(await getStateWithFormDefinition({ ...scope, stageRef })).not.toBeNull()
  })

  test('isolates stages by business, original application, and stage code', async () => {
    const first = await getStateWithFormDefinition(stageEntry)
    const otherRef = 'EXAMPLE-XYZ-456'
    await saveApplicationState({ sbi, grantCode, grantVersion, state: { $$__referenceNumber: otherRef } })
    const otherApplication = await getStateWithFormDefinition({ ...stageEntry, applicationRef: otherRef })
    const otherStage = await getStateWithFormDefinition({ ...stageEntry, stageCode: 'interview' })
    expect(new Set([first.state.stageRef, otherApplication.state.stageRef, otherStage.state.stageRef]).size).toBe(3)

    const otherBusiness = { ...stageEntry, sbi: 'other-business' }
    expect(await getStateWithFormDefinition(otherBusiness)).toBeNull()
    const foreignStage = await getStateWithFormDefinition({
      ...scope,
      sbi: otherBusiness.sbi,
      stageRef: first.state.stageRef
    })
    expect(foreignStage).toBeNull()
    expect(await getStateWithFormDefinition({ ...stageEntry, stageCode: 'constructor' })).toBeNull()
    await expect(
      saveApplicationState({ ...otherBusiness, grantVersion, stageRef: first.state.stageRef, state: {} })
    ).rejects.toMatchObject({ output: { statusCode: 404 } })
  })

  test('clears a stage and rejects retired references on a single-application grant', async () => {
    await db
      .collection('config__form_definitions')
      .updateOne({ grantCode }, { $set: { allowMultipleApplications: false } })
    await saveApplicationState({
      sbi,
      grantCode,
      grantVersion,
      state: { $$__referenceNumber: applicationRef, answer: 'default answer' }
    })
    const {
      state: { stageRef }
    } = await getStateWithFormDefinition(stageEntry)
    await saveApplicationState({ sbi, grantCode, grantVersion, stageRef, state: { answer: 'stage answer' } })

    const newStageRef = await resetApplicationStage({ ...scope, grantVersion, stageRef })
    expect(newStageRef).not.toBe(stageRef)

    const cleared = await getStateWithFormDefinition({ ...scope, stageRef: newStageRef })
    expect(cleared.state).toMatchObject({
      stageRef: newStageRef,
      originalApplicationRef: applicationRef,
      stageCode
    })
    expect(cleared.state.state).toEqual({ $$__referenceNumber: newStageRef })
    expect((await getStateWithFormDefinition(stageEntry)).state.stageRef).toBe(newStageRef)
    expect(await getStateWithFormDefinition({ ...scope, stageRef, includeDefinition: false })).toBeNull()
    expect((await getStateWithFormDefinition({ ...scope, applicationRef })).state.state.answer).toBe('default answer')
    await expect(saveApplicationState({ sbi, grantCode, grantVersion, stageRef, state: {} })).rejects.toMatchObject({
      output: { statusCode: 404 }
    })
    await expect(resetApplicationStage({ ...scope, grantVersion, stageRef })).rejects.toMatchObject({
      message: 'Application stage not found',
      output: { statusCode: 404 }
    })
  })

  test('rejects resetting a stage with a stale grant version and preserves the stage answers', async () => {
    const {
      state: { stageRef }
    } = await getStateWithFormDefinition(stageEntry)
    await saveApplicationState({ sbi, grantCode, grantVersion, stageRef, state: { answer: 'stage answer' } })

    await expect(resetApplicationStage({ ...scope, grantVersion: '0.1.0', stageRef })).rejects.toMatchObject({
      message: 'The application stage version has changed',
      output: { statusCode: 409 }
    })
    const { state } = await getStateWithFormDefinition({ ...scope, stageRef })
    expect(state.state.answer).toBe('stage answer')
  })

  test('rejects resetting a stage when its pinned major has no active form definition', async () => {
    const {
      state: { stageRef }
    } = await getStateWithFormDefinition(stageEntry)
    await db.collection('config__form_definitions').updateOne({ grantCode, major: 1 }, { $set: { status: 'draft' } })

    await expect(resetApplicationStage({ ...scope, grantVersion, stageRef })).rejects.toMatchObject({
      message: 'Application stage definition not found',
      output: { statusCode: 404 }
    })
  })

  test('shares the sequence across stages and never reuses a reference during 100 clears', async () => {
    const [evidence, interview] = await Promise.all([
      getStateWithFormDefinition(stageEntry),
      getStateWithFormDefinition({ ...stageEntry, stageCode: 'interview' })
    ])
    const references = new Set([evidence.state.stageRef, interview.state.stageRef])
    let stageRef = evidence.state.stageRef

    for (let attempt = 0; attempt < 100; attempt++) {
      stageRef = await resetApplicationStage({ ...scope, grantVersion, stageRef })
      expect(stageRef).toMatch(/^EXAMPLE-ABC-123-[ABCDEFHJKLMNPRSTUVWXYZ23456789]{3}$/)
      references.add(stageRef)
    }

    expect(references.size).toBe(102)
    expect((await getStateWithFormDefinition({ ...stageEntry, stageCode: 'interview' })).state.stageRef).toBe(
      interview.state.stageRef
    )
  })

  test('refuses to wrap the sequence and leaves the stage answers intact', async () => {
    const {
      state: { stageRef }
    } = await getStateWithFormDefinition(stageEntry)
    await saveApplicationState({ sbi, grantCode, grantVersion, stageRef, state: { answer: 'stage answer' } })
    await db
      .collection('state__grant_application_state')
      .updateOne({ sbi, grantCode, applicationRef }, { $set: { stageReferenceSequence: 27000 } })

    await expect(resetApplicationStage({ ...scope, grantVersion, stageRef })).rejects.toMatchObject({
      output: { statusCode: 409 }
    })
    const opened = await getStateWithFormDefinition({ ...scope, stageRef })
    expect(opened.state.state.answer).toBe('stage answer')
  })

  test('still opens an application with a hyphenated reference prefix as a default application', async () => {
    const prefixed = 'PROJECT-NORTH-ABC-DEF'
    await saveApplicationState({ sbi, grantCode, grantVersion, state: { $$__referenceNumber: prefixed } })
    const opened = await getStateWithFormDefinition({ ...scope, applicationRef: prefixed })
    expect(opened.state.applicationRef).toBe(prefixed)
    expect(opened.definition.definition).toEqual(defaultDefinition)
  })
})
