import { stateSaveSchema, stateRetrieveSchema, stateWithDefinitionSchema, addSubmissionSchema } from './state.schema.js'

const validSave = {
  sbi: '123456789',
  grantCode: 'farm-payments',
  grantVersion: '1.0.0',
  state: { applicationStatus: 'IN_PROGRESS' }
}

describe('grantVersion validation', () => {
  test('accepts a valid semver string', () => {
    const { error, value } = stateSaveSchema.validate(validSave)
    expect(error).toBeUndefined()
    expect(value.grantVersion).toBe('1.0.0')
  })

  test('defaults to "1.0.0" when omitted', () => {
    const { grantVersion, ...withoutVersion } = validSave
    const { error, value } = stateSaveSchema.validate(withoutVersion)
    expect(error).toBeUndefined()
    expect(value.grantVersion).toBe('1.0.0')
  })

  // TEMPORARY: grants-ui still sends the legacy integer 1 until it adopts semver.
  test('coerces the legacy integer 1 to "1.0.0"', () => {
    const { error, value } = stateSaveSchema.validate({ ...validSave, grantVersion: 1 })
    expect(error).toBeUndefined()
    expect(value.grantVersion).toBe('1.0.0')
  })

  test('coerces the legacy string "1" to "1.0.0"', () => {
    const { error, value } = stateRetrieveSchema.validate({
      sbi: '123456789',
      grantCode: 'farm-payments',
      grantVersion: '1'
    })
    expect(error).toBeUndefined()
    expect(value.grantVersion).toBe('1.0.0')
  })

  test('rejects other non-semver integers', () => {
    const { error } = stateSaveSchema.validate({ ...validSave, grantVersion: 2 })
    expect(error).toBeDefined()
    expect(error.message).toContain('must be a semver string')
  })

  test('rejects a malformed version string', () => {
    const { error } = stateSaveSchema.validate({ ...validSave, grantVersion: 'v1.2' })
    expect(error).toBeDefined()
    expect(error.message).toContain('must be a semver string')
  })

  test('coerces the legacy integer 1 for required submission grantVersion', () => {
    const { error, value } = addSubmissionSchema.validate({
      crn: 'CRN123',
      sbi: '123456789',
      grantCode: 'farm-payments',
      grantVersion: 1,
      referenceNumber: 'REF-1',
      submittedAt: new Date('2024-01-01T00:00:00.000Z')
    })
    expect(error).toBeUndefined()
    expect(value.grantVersion).toBe('1.0.0')
  })
})

describe('stateWithDefinitionSchema', () => {
  test('accepts a stage reference on its own', () => {
    const { error } = stateWithDefinitionSchema.validate({
      sbi: '123456789',
      grantCode: 'farm-payments',
      stageRef: 'ABC-DEF-234-K7M'
    })
    expect(error).toBeUndefined()
  })

  test.each([{ applicationRef: 'ABC-DEF-234' }, { stageCode: 'evidence' }])(
    'rejects competing stage and application selectors %j',
    (fields) => {
      const { error } = stateWithDefinitionSchema.validate({
        sbi: '123456789',
        grantCode: 'farm-payments',
        stageRef: 'ABC-DEF-234-K7M',
        ...fields
      })
      expect(error).toBeDefined()
    }
  )

  test('accepts sbi + grantCode and defaults includeDefinition to true', () => {
    const { error, value } = stateWithDefinitionSchema.validate({ sbi: '123456789', grantCode: 'farm-payments' })
    expect(error).toBeUndefined()
    expect(value).toEqual({ sbi: '123456789', grantCode: 'farm-payments', includeDefinition: true })
  })

  test('accepts an explicit includeDefinition: false', () => {
    const { error, value } = stateWithDefinitionSchema.validate({
      sbi: '123456789',
      grantCode: 'farm-payments',
      includeDefinition: false
    })
    expect(error).toBeUndefined()
    expect(value.includeDefinition).toBe(false)
  })

  test('rejects a non-boolean includeDefinition', () => {
    const { error } = stateWithDefinitionSchema.validate({
      sbi: '123456789',
      grantCode: 'farm-payments',
      includeDefinition: 'nope'
    })
    expect(error).toBeDefined()
  })

  test('rejects a missing sbi', () => {
    const { error } = stateWithDefinitionSchema.validate({ grantCode: 'farm-payments' })
    expect(error).toBeDefined()
  })

  test('rejects a missing grantCode', () => {
    const { error } = stateWithDefinitionSchema.validate({ sbi: '123456789' })
    expect(error).toBeDefined()
  })

  test('rejects unknown fields (e.g. a stray referenceNumber)', () => {
    const { error } = stateWithDefinitionSchema.validate({
      sbi: '123456789',
      grantCode: 'farm-payments',
      referenceNumber: 'REF-1'
    })
    expect(error).toBeDefined()
  })
})

describe('stateSaveSchema createdAt', () => {
  test('accepts an ISO creation date and parses it', () => {
    const { error, value } = stateSaveSchema.validate({ ...validSave, createdAt: '2026-01-02T00:00:00.000Z' })
    expect(error).toBeUndefined()
    expect(value.createdAt).toEqual(new Date('2026-01-02T00:00:00.000Z'))
  })

  test('leaves createdAt undefined when omitted', () => {
    const { error, value } = stateSaveSchema.validate(validSave)
    expect(error).toBeUndefined()
    expect(value.createdAt).toBeUndefined()
  })

  test('rejects a creation date that is not a date', () => {
    const { error } = stateSaveSchema.validate({ ...validSave, createdAt: 'yesterday' })
    expect(error).toBeDefined()
  })

  test('rejects a creation date that is not ISO 8601', () => {
    const { error } = stateSaveSchema.validate({ ...validSave, createdAt: '02/01/2026' })
    expect(error?.message).toMatch(/"createdAt" must be in ISO 8601 date format/)
  })

  test('rejects a creation date in the future', () => {
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
    const { error } = stateSaveSchema.validate({ ...validSave, createdAt: tomorrow })
    expect(error?.message).toMatch(/"createdAt" must be less than or equal to "now"/)
  })
})
