import { MongoClient } from 'mongodb'
import { FORM_DEFINITION_STATUS } from './config.constants.js'
import {
  initConfigRepository,
  resolveLatestVersion,
  resolveLatestVersionWithinMajor,
  resolveLatestStageVersionWithinMajor,
  getDefinition,
  getDefinitionStatuses,
  updateDefinitionStatus,
  definitionStatusKey,
  getAllActiveGrants
} from './config.repository.js'
import { up as createConfigIndexes } from '~/migrations/config/20260603163943-create-indexes.js'

const COLLECTION = 'config__form_definitions'

const makeDefinition = (overrides = {}) => ({
  grantCode: 'farm-payments',
  id: 'fd-001',
  title: 'Farm Payments Application',
  major: 1,
  minor: 0,
  patch: 0,
  definition: { pages: [] },
  status: FORM_DEFINITION_STATUS.ACTIVE,
  updatedAt: new Date('2024-01-01T00:00:00.000Z'),
  ...overrides
})

describe('config.repository', () => {
  let connection
  let db

  beforeAll(async () => {
    connection = await MongoClient.connect(process.env.MONGO_URI)
    db = connection.db('grants-ui-config-test')
    await createConfigIndexes(db)
    initConfigRepository(db)
  })

  afterAll(async () => {
    await db
      .collection(COLLECTION)
      .drop()
      .catch(() => {})
    await connection.close()
  })

  beforeEach(async () => {
    await db.collection(COLLECTION).deleteMany({})
  })

  describe('createConfigIndexes', () => {
    test('creates compound index for resolveLatestVersion queries', async () => {
      const indexes = await db.collection(COLLECTION).indexes()
      const idx = indexes.find(
        (i) =>
          i.key.grantCode === 1 && i.key.status === 1 && i.key.major === -1 && i.key.minor === -1 && i.key.patch === -1
      )
      expect(idx).toBeDefined()
    })

    test('creates exact-match index for getDefinition queries', async () => {
      const indexes = await db.collection(COLLECTION).indexes()
      const idx = indexes.find(
        (i) => i.key.grantCode === 1 && i.key.major === 1 && i.key.minor === 1 && i.key.patch === 1
      )
      expect(idx).toBeDefined()
    })
  })

  describe('resolveLatestVersion', () => {
    test('returns the highest semver live document for a grantCode', async () => {
      await db
        .collection(COLLECTION)
        .insertMany([
          makeDefinition({ major: 1, minor: 0, patch: 0 }),
          makeDefinition({ major: 2, minor: 3, patch: 1 }),
          makeDefinition({ major: 2, minor: 1, patch: 0 })
        ])

      const result = await resolveLatestVersion('farm-payments')

      expect(result).toMatchObject({ major: 2, minor: 3, patch: 1 })
    })

    test('ignores draft documents', async () => {
      await db
        .collection(COLLECTION)
        .insertMany([
          makeDefinition({ major: 1, minor: 0, patch: 0, status: FORM_DEFINITION_STATUS.ACTIVE }),
          makeDefinition({ major: 2, minor: 0, patch: 0, status: FORM_DEFINITION_STATUS.DRAFT })
        ])

      const result = await resolveLatestVersion('farm-payments')

      expect(result).toMatchObject({ major: 1, minor: 0, patch: 0 })
    })

    test('returns null when no live documents exist', async () => {
      await db.collection(COLLECTION).insertOne(makeDefinition({ status: FORM_DEFINITION_STATUS.DRAFT }))

      const result = await resolveLatestVersion('farm-payments')

      expect(result).toBeNull()
    })

    test('returns null when grantCode does not exist', async () => {
      const result = await resolveLatestVersion('unknown-grant')

      expect(result).toBeNull()
    })

    test('does not return documents for a different grantCode', async () => {
      await db.collection(COLLECTION).insertOne(makeDefinition({ grantCode: 'other-grant' }))

      const result = await resolveLatestVersion('farm-payments')

      expect(result).toBeNull()
    })
  })

  describe('resolveLatestVersionWithinMajor', () => {
    test('returns the highest minor/patch within the pinned major', async () => {
      await db
        .collection(COLLECTION)
        .insertMany([
          makeDefinition({ major: 1, minor: 0, patch: 0 }),
          makeDefinition({ major: 1, minor: 2, patch: 5 }),
          makeDefinition({ major: 1, minor: 2, patch: 3 }),
          makeDefinition({ major: 2, minor: 0, patch: 0 })
        ])

      const result = await resolveLatestVersionWithinMajor('farm-payments', 1)

      expect(result).toMatchObject({ major: 1, minor: 2, patch: 5 })
    })

    test('ignores draft documents within the pinned major', async () => {
      await db
        .collection(COLLECTION)
        .insertMany([
          makeDefinition({ major: 1, minor: 1, patch: 0, status: FORM_DEFINITION_STATUS.ACTIVE }),
          makeDefinition({ major: 1, minor: 2, patch: 0, status: FORM_DEFINITION_STATUS.DRAFT })
        ])

      const result = await resolveLatestVersionWithinMajor('farm-payments', 1)

      expect(result).toMatchObject({ minor: 1, patch: 0 })
    })

    test('returns null when no live documents exist for the pinned major', async () => {
      await db.collection(COLLECTION).insertOne(makeDefinition({ major: 2, minor: 0, patch: 0 }))

      const result = await resolveLatestVersionWithinMajor('farm-payments', 1)

      expect(result).toBeNull()
    })
  })

  test.each([
    ['latest active version', () => resolveLatestVersion('farm-payments')],
    ['latest active version within a major', () => resolveLatestVersionWithinMajor('farm-payments', 1)],
    ['exact version', () => getDefinition('farm-payments', 1, 0, 0)]
  ])('returns the default form and grant metadata for the %s', async (_version, resolveDefinition) => {
    const defaultForm = makeDefinition({ allowMultipleApplications: true })
    await db.collection(COLLECTION).insertOne({
      ...defaultForm,
      stages: { 'supporting-evidence': { name: 'Supporting evidence' } }
    })

    const result = await resolveDefinition()

    expect(result).toMatchObject(defaultForm)
    expect(result).not.toHaveProperty('stages')
  })

  test('returns only the selected stage and grant metadata from the latest active version within the pinned major', async () => {
    const stage = { name: 'Supporting evidence', pages: [] }
    const definition = makeDefinition({
      minor: 2,
      patch: 1,
      allowMultipleApplications: true,
      stages: { 'supporting-evidence': stage, interview: { name: 'Interview' } }
    })
    await db
      .collection(COLLECTION)
      .insertMany([
        makeDefinition({ minor: 2 }),
        definition,
        makeDefinition({ minor: 3, status: FORM_DEFINITION_STATUS.DRAFT }),
        makeDefinition({ major: 2 })
      ])

    const result = await resolveLatestStageVersionWithinMajor('farm-payments', 1, 'supporting-evidence')

    expect(result).toEqual({
      grantCode: 'farm-payments',
      major: 1,
      minor: 2,
      patch: 1,
      status: FORM_DEFINITION_STATUS.ACTIVE,
      allowMultipleApplications: true,
      updatedAt: definition.updatedAt,
      stages: { 'supporting-evidence': stage }
    })
  })

  describe('updateDefinitionStatus', () => {
    test('updates only the status and updatedAt of the matching version', async () => {
      await db.collection(COLLECTION).insertOne(
        makeDefinition({
          major: 1,
          minor: 0,
          patch: 0,
          status: FORM_DEFINITION_STATUS.DRAFT,
          definition: { pages: ['unchanged'] }
        })
      )

      await updateDefinitionStatus({
        grantCode: 'farm-payments',
        major: 1,
        minor: 0,
        patch: 0,
        status: FORM_DEFINITION_STATUS.ACTIVE,
        updatedAt: new Date('2024-05-05T00:00:00.000Z')
      })

      const result = await getDefinition('farm-payments', 1, 0, 0)

      expect(result).toMatchObject({
        status: FORM_DEFINITION_STATUS.ACTIVE,
        updatedAt: new Date('2024-05-05T00:00:00.000Z'),
        definition: { pages: ['unchanged'] }
      })
    })

    test('does not modify updatedAt when it is not provided', async () => {
      await db.collection(COLLECTION).insertOne(
        makeDefinition({
          major: 1,
          minor: 0,
          patch: 0,
          status: FORM_DEFINITION_STATUS.DRAFT,
          updatedAt: new Date('2024-01-01T00:00:00.000Z')
        })
      )

      await updateDefinitionStatus({
        grantCode: 'farm-payments',
        major: 1,
        minor: 0,
        patch: 0,
        status: FORM_DEFINITION_STATUS.ACTIVE
      })

      const result = await getDefinition('farm-payments', 1, 0, 0)

      expect(result).toMatchObject({
        status: FORM_DEFINITION_STATUS.ACTIVE,
        updatedAt: new Date('2024-01-01T00:00:00.000Z')
      })
    })
  })

  describe('getDefinition', () => {
    test('returns the document matching the exact semver', async () => {
      await db
        .collection(COLLECTION)
        .insertMany([
          makeDefinition({ major: 1, minor: 0, patch: 0 }),
          makeDefinition({ major: 1, minor: 2, patch: 3 })
        ])

      const result = await getDefinition('farm-payments', 1, 2, 3)

      expect(result).toMatchObject({ major: 1, minor: 2, patch: 3 })
    })

    test('returns null when the exact version does not exist', async () => {
      await db.collection(COLLECTION).insertOne(makeDefinition({ major: 1, minor: 0, patch: 0 }))

      const result = await getDefinition('farm-payments', 9, 9, 9)

      expect(result).toBeNull()
    })

    test('returns null when grantCode does not match', async () => {
      await db
        .collection(COLLECTION)
        .insertOne(makeDefinition({ grantCode: 'other-grant', major: 1, minor: 0, patch: 0 }))

      const result = await getDefinition('farm-payments', 1, 0, 0)

      expect(result).toBeNull()
    })

    test('returns draft documents (no status filter)', async () => {
      await db
        .collection(COLLECTION)
        .insertOne(makeDefinition({ major: 1, minor: 0, patch: 0, status: FORM_DEFINITION_STATUS.DRAFT }))

      const result = await getDefinition('farm-payments', 1, 0, 0)

      expect(result).toMatchObject({ status: FORM_DEFINITION_STATUS.DRAFT })
    })
  })

  describe('getAllActiveGrants', () => {
    test('returns one entry per grant with title and description from the latest active version', async () => {
      await db.collection(COLLECTION).insertMany([
        makeDefinition({
          grantCode: 'woodland',
          major: 1,
          minor: 0,
          patch: 0,
          title: 'Woodland v1',
          description: 'Old desc'
        }),
        makeDefinition({
          grantCode: 'woodland',
          major: 2,
          minor: 0,
          patch: 0,
          title: 'Woodland v2',
          description: 'New desc'
        }),
        makeDefinition({
          grantCode: 'farm-payments',
          major: 1,
          minor: 0,
          patch: 0,
          title: 'Farm Payments',
          description: 'Farm desc'
        })
      ])

      const result = await getAllActiveGrants()

      expect(result).toHaveLength(2)
      expect(result).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ grantCode: 'woodland', title: 'Woodland v2', description: 'New desc' }),
          expect.objectContaining({ grantCode: 'farm-payments', title: 'Farm Payments', description: 'Farm desc' })
        ])
      )
    })

    test('excludes draft versions', async () => {
      await db.collection(COLLECTION).insertMany([
        makeDefinition({
          grantCode: 'woodland',
          major: 1,
          minor: 0,
          patch: 0,
          status: FORM_DEFINITION_STATUS.ACTIVE
        }),
        makeDefinition({
          grantCode: 'farm-payments',
          major: 1,
          minor: 0,
          patch: 0,
          status: FORM_DEFINITION_STATUS.DRAFT
        })
      ])

      const result = await getAllActiveGrants()

      expect(result).toHaveLength(1)
      expect(result[0]).toMatchObject({ grantCode: 'woodland' })
    })

    test('returns empty array when there are no active grants', async () => {
      await db.collection(COLLECTION).insertOne(makeDefinition({ status: FORM_DEFINITION_STATUS.DRAFT }))

      const result = await getAllActiveGrants()

      expect(result).toEqual([])
    })

    test('does not include _id in the result', async () => {
      await db.collection(COLLECTION).insertOne(makeDefinition())

      const result = await getAllActiveGrants()

      expect(result[0]).not.toHaveProperty('_id')
    })
  })

  describe('getDefinitionStatuses', () => {
    test('returns an empty map when no grant codes are given', async () => {
      const result = await getDefinitionStatuses([])

      expect(result).toBeInstanceOf(Map)
      expect(result.size).toBe(0)
    })

    test('maps every stored version status for the requested grants in one query', async () => {
      await db.collection(COLLECTION).insertMany([
        makeDefinition({
          grantCode: 'farm-payments',
          major: 1,
          minor: 0,
          patch: 0,
          status: FORM_DEFINITION_STATUS.ACTIVE
        }),
        makeDefinition({
          grantCode: 'farm-payments',
          major: 2,
          minor: 0,
          patch: 0,
          status: FORM_DEFINITION_STATUS.DRAFT
        }),
        makeDefinition({
          grantCode: 'woodland',
          major: 1,
          minor: 1,
          patch: 0,
          status: FORM_DEFINITION_STATUS.ACTIVE
        }),
        makeDefinition({
          grantCode: 'other-grant',
          major: 5,
          minor: 0,
          patch: 0,
          status: FORM_DEFINITION_STATUS.ACTIVE
        })
      ])

      const result = await getDefinitionStatuses(['farm-payments', 'woodland'])

      expect(result.size).toBe(3)
      expect(result.get(definitionStatusKey('farm-payments', 1, 0, 0))).toBe(FORM_DEFINITION_STATUS.ACTIVE)
      expect(result.get(definitionStatusKey('farm-payments', 2, 0, 0))).toBe(FORM_DEFINITION_STATUS.DRAFT)
      expect(result.get(definitionStatusKey('woodland', 1, 1, 0))).toBe(FORM_DEFINITION_STATUS.ACTIVE)
      expect(result.has(definitionStatusKey('other-grant', 5, 0, 0))).toBe(false)
    })
  })
})
