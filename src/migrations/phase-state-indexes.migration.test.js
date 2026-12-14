/**
 * Tests for the `phase-state-indexes` migrate-mongo migration.
 *
 * See create-indexes.migration.test.js for why this spec lives under
 * `src/migrations/` rather than alongside the migration file itself.
 */
import { MongoClient } from 'mongodb'
import { up as upMultiApplicationIndexes } from '~/migrations/state/20260924000000-multi-application-indexes.js'
import { up as upLookupIndex } from '~/migrations/state/20260930000000-add-application-lookup-index.js'
import {
  up as upPhaseStateIndexes,
  down as downPhaseStateIndexes
} from '~/migrations/state/20261211000000-phase-state-indexes.js'

const COLLECTION = 'state__grant_application_state'
const DUPLICATE_KEY = 11000

const PREVIOUS_INDEXES = {
  sbi_1_grantCode_1_grantVersion_1_single_app: { sbi: 1, grantCode: 1, grantVersion: 1 },
  sbi_1_grantCode_1_applicationRef_1_multi_app: { sbi: 1, grantCode: 1, applicationRef: 1 },
  sbi_1_grantCode_1_grantVersion_1_applicationRef_1_lookup: { sbi: 1, grantCode: 1, grantVersion: 1, applicationRef: 1 }
}

const PHASE_INDEXES = {
  sbi_1_grantCode_1_grantVersion_1_phaseCode_1_single_app: { sbi: 1, grantCode: 1, grantVersion: 1, phaseCode: 1 },
  sbi_1_grantCode_1_applicationRef_1_phaseCode_1_multi_app: { sbi: 1, grantCode: 1, applicationRef: 1, phaseCode: 1 },
  sbi_1_grantCode_1_grantVersion_1_applicationRef_1_phaseCode_1_lookup: {
    sbi: 1,
    grantCode: 1,
    grantVersion: 1,
    applicationRef: 1,
    phaseCode: 1
  }
}

const singleApp = (overrides = {}) => ({
  sbi: '1',
  grantCode: 'g1',
  grantVersion: '1.0.0',
  allowMultipleApplications: false,
  state: {},
  ...overrides
})

const multiApp = (overrides = {}) =>
  singleApp({ allowMultipleApplications: true, applicationRef: 'REF-1', ...overrides })

describe('phase-state-indexes migration', () => {
  let connection
  let db

  const indexesByName = async () =>
    Object.fromEntries((await db.collection(COLLECTION).indexes()).map((index) => [index.name, index]))

  beforeAll(async () => {
    connection = await MongoClient.connect(process.env.MONGO_URI)
    db = connection.db('phase-state-indexes-migration-test')
  })

  beforeEach(async () => {
    await upMultiApplicationIndexes(db)
    await upLookupIndex(db)
  })

  afterEach(async () => {
    await db
      .collection(COLLECTION)
      .drop()
      .catch(() => {})
  })

  afterAll(async () => {
    await connection.close()
  })

  test('replaces the state indexes with ones keyed on phaseCode, and is idempotent', async () => {
    await upPhaseStateIndexes(db)
    await upPhaseStateIndexes(db)

    const indexes = await indexesByName()

    for (const [name, key] of Object.entries(PHASE_INDEXES)) {
      expect(indexes[name].key).toEqual(key)
    }
    expect(indexes.sbi_1_grantCode_1_grantVersion_1_phaseCode_1_single_app).toMatchObject({
      unique: true,
      partialFilterExpression: { allowMultipleApplications: false }
    })
    expect(indexes.sbi_1_grantCode_1_applicationRef_1_phaseCode_1_multi_app).toMatchObject({
      unique: true,
      partialFilterExpression: { allowMultipleApplications: true }
    })
    expect(indexes.sbi_1_grantCode_1_grantVersion_1_applicationRef_1_phaseCode_1_lookup.unique).toBeUndefined()
    for (const name of Object.keys(PREVIOUS_INDEXES)) {
      expect(indexes[name]).toBeUndefined()
    }
  })

  test('lets default-phase and phase state share a key, and different phases share it too', async () => {
    await upPhaseStateIndexes(db)

    await expect(
      db
        .collection(COLLECTION)
        .insertMany([
          singleApp(),
          singleApp({ phaseCode: 'phase-two' }),
          singleApp({ phaseCode: 'phase-three' }),
          multiApp(),
          multiApp({ phaseCode: 'phase-two' }),
          multiApp({ phaseCode: 'phase-three' })
        ])
    ).resolves.toMatchObject({ insertedCount: 6 })
  })

  test.each([
    ['default-phase single-application', singleApp()],
    ['phase single-application', singleApp({ phaseCode: 'phase-two' })],
    ['default-phase multi-application', multiApp()],
    ['phase multi-application', multiApp({ phaseCode: 'phase-two' })]
  ])('still rejects a duplicate %s document', async (_label, document) => {
    await upPhaseStateIndexes(db)
    await db.collection(COLLECTION).insertOne({ ...document })

    await expect(db.collection(COLLECTION).insertOne({ ...document })).rejects.toMatchObject({ code: DUPLICATE_KEY })
  })

  describe('lookup coverage', () => {
    beforeEach(async () => {
      await upPhaseStateIndexes(db)
      await db.collection(COLLECTION).insertMany(
        Array.from({ length: 200 }, (_, i) =>
          singleApp({
            sbi: `S${i}`,
            allowMultipleApplications: i % 2 === 0,
            applicationRef: `REF-${i}`,
            ...(i % 3 === 0 && { phaseCode: 'phase-two' })
          })
        )
      )
    })

    test.each([
      [
        'default-phase sbi + grantCode + grantVersion',
        { sbi: 'S100', grantVersion: '1.0.0', phaseCode: { $exists: false } }
      ],
      ['phase sbi + grantCode + grantVersion', { sbi: 'S99', grantVersion: '1.0.0', phaseCode: 'phase-two' }],
      ['phase sbi + grantCode', { sbi: 'S99', phaseCode: 'phase-two' }],
      ['phase sbi + grantCode + applicationRef', { sbi: 'S99', applicationRef: 'REF-99', phaseCode: 'phase-two' }]
    ])('a %s lookup uses an index rather than scanning the collection', async (_label, filter) => {
      const plan = await db
        .collection(COLLECTION)
        .find({ grantCode: 'g1', ...filter })
        .explain('executionStats')

      expect(JSON.stringify(plan.queryPlanner.winningPlan)).not.toContain('COLLSCAN')
      expect(plan.executionStats.totalDocsExamined).toBeLessThan(10)
    })
  })

  test('down restores the previous indexes', async () => {
    await upPhaseStateIndexes(db)
    await downPhaseStateIndexes(db)

    const indexes = await indexesByName()

    for (const [name, key] of Object.entries(PREVIOUS_INDEXES)) {
      expect(indexes[name].key).toEqual(key)
    }
    for (const name of Object.keys(PHASE_INDEXES)) {
      expect(indexes[name]).toBeUndefined()
    }
  })
})
