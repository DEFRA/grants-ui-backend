import { MongoClient } from 'mongodb'
import {
  findDraftApplicationsForReporting,
  hasReportingRun,
  initStateRepository,
  lockReportingTask,
  recordReportingRun
} from './state.repository.js'

describe('state.repository reporting', () => {
  let connection
  let db

  beforeAll(async () => {
    connection = await MongoClient.connect(process.env.MONGO_URI)
    db = connection.db('state-repository-reporting-test')
    initStateRepository(db)
  })

  afterAll(async () => {
    initStateRepository(null)
    await connection.close()
  })

  beforeEach(async () => {
    await db.dropDatabase()
  })

  test('findDraftApplicationsForReporting returns drafts and restarted withdrawals, without their answers', async () => {
    const createdAt = new Date('2026-11-02T09:14:22.000Z')
    const updatedAt = new Date('2026-12-13T16:40:05.000Z')
    const application = (applicationRef, state) => ({
      sbi: '106284736',
      grantCode: 'woodland',
      grantVersion: '1.2.0',
      applicationRef,
      allowMultipleApplications: true,
      state,
      createdAt,
      updatedAt
    })

    await db
      .collection('state__grant_application_state')
      .insertMany([
        application('DRAFT-NO-STATUS', { answer: 'yes' }),
        application('DRAFT-NULL-STATUS', { applicationStatus: null }),
        application('SUBMITTED', { applicationStatus: 'SUBMITTED' }),
        application('REOPENED', { applicationStatus: 'REOPENED' }),
        application('CLEARED-UNTOUCHED', { applicationStatus: 'CLEARED' }),
        application('CLEARED-RESTARTED', { applicationStatus: 'CLEARED', answer: 'yes' }),
        application('PURGED', { applicationStatus: 'PURGED' }),
        application('CLAIM-STARTED', { applicationStatus: 'CLAIM_STARTED' }),
        application('CLAIM-SUBMITTED', { applicationStatus: 'CLAIM_SUBMITTED' })
      ])

    const drafts = await findDraftApplicationsForReporting()

    const draft = (applicationRef) => ({
      sbi: '106284736',
      grantCode: 'woodland',
      grantVersion: '1.2.0',
      applicationRef,
      createdAt,
      updatedAt
    })
    expect(drafts).toEqual([draft('DRAFT-NO-STATUS'), draft('DRAFT-NULL-STATUS'), draft('CLEARED-RESTARTED')])
  })

  test('hasReportingRun is true only once the run has been recorded', async () => {
    expect(await hasReportingRun('unsubmitted-applications:2026-12-15')).toBe(false)

    await recordReportingRun('unsubmitted-applications:2026-12-15')

    expect(await hasReportingRun('unsubmitted-applications:2026-12-15')).toBe(true)
    expect(await hasReportingRun('unsubmitted-applications:2026-12-16')).toBe(false)
  })

  test('recordReportingRun can record the same run twice', async () => {
    await recordReportingRun('unsubmitted-applications:2026-12-15')

    await expect(recordReportingRun('unsubmitted-applications:2026-12-15')).resolves.toBeUndefined()
  })

  test('lockReportingTask gives the lock to one holder until it is freed', async () => {
    const lock = await lockReportingTask('reportUnsubmittedApplications')
    expect(lock).not.toBeNull()
    expect(await lockReportingTask('reportUnsubmittedApplications')).toBeNull()

    await lock.free()

    const nextLock = await lockReportingTask('reportUnsubmittedApplications')
    expect(nextLock).not.toBeNull()
    await nextLock.free()
  })
})
