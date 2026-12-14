import { ingestVersion } from './ingest.js'
import { upsertDefinition } from '../config.repository.js'
import { getYamlObject } from '../../../common/helpers/s3.js'
import { FORM_DEFINITION_STATUS } from '../config.constants.js'
import { log, LogCodes } from '../../../common/helpers/logging/log.js'

jest.mock('../config.repository.js', () => ({
  upsertDefinition: jest.fn()
}))

jest.mock('../../../common/helpers/s3.js', () => ({
  getYamlObject: jest.fn()
}))

jest.mock('../../../common/helpers/logging/log.js', () => {
  const actual = jest.requireActual('../../../common/helpers/logging/log.js')
  return { ...actual, log: jest.fn() }
})

beforeEach(() => {
  jest.clearAllMocks()
})

describe('ingestVersion', () => {
  const baseParams = () => ({
    grantCode: 'farm-payments',
    version: '1.2.3',
    bucket: 'my-bucket',
    status: FORM_DEFINITION_STATUS.ACTIVE,
    manifest: ['farm-payments/1.2.3/grants-ui/farm-payments.yaml', 'some/prefix/extra.yaml'],
    updatedAt: '2024-01-01T00:00:00.000Z'
  })

  test('fetches the primary yaml, transforms it, and upserts the definition', async () => {
    getYamlObject.mockResolvedValue({ name: 'Farm Payments', metadata: { id: 'fd-001' } })

    await ingestVersion(baseParams())

    expect(getYamlObject).toHaveBeenCalledWith('my-bucket', 'farm-payments/1.2.3/grants-ui/farm-payments.yaml')
    expect(upsertDefinition).toHaveBeenCalledWith(
      expect.objectContaining({
        grantCode: 'farm-payments',
        id: 'fd-001',
        title: 'Farm Payments',
        major: 1,
        minor: 2,
        patch: 3,
        status: FORM_DEFINITION_STATUS.ACTIVE
      })
    )
  })

  test('ingests every other grants-ui yaml in the version as a phase, excluding the allowlist', async () => {
    getYamlObject.mockImplementation(async (_bucket, path) => ({ name: path }))

    await ingestVersion({
      ...baseParams(),
      manifest: [
        'farm-payments/1.2.3/grants-ui/farm-payments.yaml',
        'farm-payments/1.2.3/grants-ui/allowlist.yaml',
        'farm-payments/1.2.3/grants-ui/phase-two.yaml',
        'farm-payments/1.2.3/grants-ui/phase-three.yaml',
        'farm-payments/1.2.3/grants-ui/nested/phase-four.yaml',
        'farm-payments/1.2.3/grants-ui/readme.md',
        'farm-payments/1.2.3/other-service/phase-five.yaml',
        'farm-payments/1.2.0/grants-ui/phase-six.yaml'
      ]
    })

    expect(getYamlObject).toHaveBeenCalledTimes(3)
    expect(upsertDefinition).toHaveBeenCalledWith(
      expect.objectContaining({
        definition: { name: 'farm-payments/1.2.3/grants-ui/farm-payments.yaml' },
        phases: {
          'phase-two': { name: 'farm-payments/1.2.3/grants-ui/phase-two.yaml' },
          'phase-three': { name: 'farm-payments/1.2.3/grants-ui/phase-three.yaml' }
        }
      })
    )
  })

  test('stores no phases when the version has only the default definition', async () => {
    getYamlObject.mockResolvedValue({ name: 'Farm Payments' })

    await ingestVersion(baseParams())

    expect(upsertDefinition).toHaveBeenCalledWith(expect.objectContaining({ phases: {} }))
  })

  test('fails the whole version without upserting when a phase cannot be fetched', async () => {
    getYamlObject.mockImplementation(async (_bucket, path) => {
      if (path.endsWith('phase-two.yaml')) {
        throw new Error('NoSuchKey')
      }
      return { name: 'Farm Payments' }
    })

    await expect(
      ingestVersion({
        ...baseParams(),
        manifest: ['farm-payments/1.2.3/grants-ui/farm-payments.yaml', 'farm-payments/1.2.3/grants-ui/phase-two.yaml']
      })
    ).rejects.toThrow('NoSuchKey')
    expect(upsertDefinition).not.toHaveBeenCalled()
  })

  test('logs after upserting via the structured log helper', async () => {
    getYamlObject.mockResolvedValue({ name: 'Farm Payments' })

    await ingestVersion(baseParams())

    expect(log).toHaveBeenCalledWith(
      LogCodes.CONFIG.INGEST_UPSERTED,
      expect.objectContaining({
        grantCode: 'farm-payments',
        version: '1.2.3',
        grantDefinitionPath: 'farm-payments/1.2.3/grants-ui/farm-payments.yaml'
      })
    )
  })

  test.each([
    ['grantCode', { grantCode: undefined }],
    ['version', { version: undefined }],
    ['bucket', { bucket: undefined }]
  ])('logs and returns when %s is missing', async (_field, overrides) => {
    await ingestVersion({ ...baseParams(), ...overrides })
    expect(log).toHaveBeenCalledWith(LogCodes.CONFIG.INGEST_MISSING_PARAMS, expect.any(Object))
    expect(upsertDefinition).not.toHaveBeenCalled()
  })

  test('logs and returns when the manifest is not an array', async () => {
    await ingestVersion({ ...baseParams(), manifest: 'farm-payments.yaml' })
    expect(log).toHaveBeenCalledWith(LogCodes.CONFIG.INGEST_EMPTY_MANIFEST, expect.any(Object))
    expect(upsertDefinition).not.toHaveBeenCalled()
  })

  test('logs and returns when the manifest is empty', async () => {
    await ingestVersion({ ...baseParams(), manifest: [] })
    expect(log).toHaveBeenCalledWith(LogCodes.CONFIG.INGEST_EMPTY_MANIFEST, expect.any(Object))
    expect(upsertDefinition).not.toHaveBeenCalled()
  })

  test('logs and returns when the manifest has no entry matching the grant yaml', async () => {
    await ingestVersion({ ...baseParams(), manifest: ['other.yaml'] })
    expect(log).toHaveBeenCalledWith(LogCodes.CONFIG.INGEST_MANIFEST_MISSING_ENTRY, expect.any(Object))
    expect(getYamlObject).not.toHaveBeenCalled()
  })
})
