import { SNSClient } from '@aws-sdk/client-sns'
import { config } from '../../config.js'
import { log, LogCodes } from '../../common/helpers/logging/log.js'
import {
  findDraftApplicationsForReporting,
  hasReportingRun,
  lockReportingTask,
  recordReportingRun
} from '../state/state.repository.js'
import { metricsCounter } from '../../common/helpers/metrics.js'
import { reportUnsubmittedApplications } from './unsubmitted-applications-report.js'

jest.mock('@aws-sdk/client-sns', () => ({
  ...jest.requireActual('@aws-sdk/client-sns'),
  SNSClient: jest.fn()
}))

jest.mock('../../config.js', () => ({
  config: {
    get: jest.fn()
  }
}))

jest.mock('../../common/helpers/logging/log.js', () => ({
  log: jest.fn(),
  LogCodes: jest.requireActual('../../common/helpers/logging/log-codes.js').LogCodes
}))

jest.mock('../../common/helpers/metrics.js', () => ({
  metricsCounter: jest.fn()
}))

jest.mock('../state/state.repository.js', () => ({
  findDraftApplicationsForReporting: jest.fn(),
  hasReportingRun: jest.fn(),
  lockReportingTask: jest.fn(),
  recordReportingRun: jest.fn()
}))

const TOPIC_ARN = 'arn:aws:sns:eu-west-2:000000000000:grants_ui_backend__sns__reporting_events'

const configValues = {
  'aws.region': 'eu-west-2',
  'aws.endpointUrl': '',
  'reporting.snsTopicArn': TOPIC_ARN,
  serviceName: 'grants-ui-backend'
}

const draft = (applicationRef, grantCode = 'woodland') => ({
  sbi: '106284736',
  grantCode,
  grantVersion: '1.2.0',
  applicationRef,
  createdAt: new Date('2026-11-02T09:14:22.000Z'),
  updatedAt: new Date('2026-12-13T16:40:05.000Z')
})

const send = jest.fn()
const lock = { free: jest.fn() }

const publishedEvents = () => send.mock.calls.map(([command]) => JSON.parse(command.input.Message))

beforeEach(() => {
  jest.clearAllMocks()
  jest.useFakeTimers().setSystemTime(new Date('2026-12-15T00:00:03.000Z'))
  config.get.mockImplementation((key) => configValues[key])
  SNSClient.mockImplementation(() => ({ send }))
  send.mockResolvedValue({ MessageId: 'message-1' })
  lockReportingTask.mockResolvedValue(lock)
  hasReportingRun.mockResolvedValue(false)
  findDraftApplicationsForReporting.mockResolvedValue([])
  recordReportingRun.mockResolvedValue()
  lock.free.mockResolvedValue(true)
})

afterEach(() => {
  jest.useRealTimers()
})

describe('reportUnsubmittedApplications', () => {
  test('publishes the drafts as a single batch when they fit in one event', async () => {
    findDraftApplicationsForReporting.mockResolvedValue([draft('ABC-123'), draft('DEF-456', 'sfi')])

    await reportUnsubmittedApplications()

    expect(send.mock.calls[0][0].input.TopicArn).toBe(TOPIC_ARN)
    const [event] = publishedEvents()
    expect(event).toMatchObject({ application: 'grants-ui-backend', service: 'grants' })
    expect(event.eventData).toEqual({
      eventType: 'UNSUBMITTED_APPLICATIONS',
      snapshotId: expect.any(String),
      batchNumber: 1,
      batchCount: 1,
      applications: [
        {
          applicationType: 'woodland',
          applicationId: 'ABC-123',
          sbi: '106284736',
          grantVersion: '1.2.0',
          createdAt: '2026-11-02T09:14:22.000Z',
          lastModifiedAt: '2026-12-13T16:40:05.000Z'
        },
        {
          applicationType: 'sfi',
          applicationId: 'DEF-456',
          sbi: '106284736',
          grantVersion: '1.2.0',
          createdAt: '2026-11-02T09:14:22.000Z',
          lastModifiedAt: '2026-12-13T16:40:05.000Z'
        }
      ]
    })
    expect(recordReportingRun).toHaveBeenCalledWith('unsubmitted-applications:2026-12-15')
    expect(log).toHaveBeenCalledWith(LogCodes.REPORTING.SNAPSHOT_PUBLISHED, {
      applicationCount: 2,
      skippedCount: 0,
      eventCount: 1,
      countsByScheme: 'woodland:1,sfi:1'
    })
    expect(lock.free).toHaveBeenCalled()
    expect(metricsCounter).toHaveBeenCalledWith('reporting-snapshot-published')
    expect(metricsCounter).not.toHaveBeenCalledWith('reporting-drafts-skipped', expect.anything())
  })

  test('leaves out applicationId when a draft has no reference', async () => {
    findDraftApplicationsForReporting.mockResolvedValue([draft(undefined)])

    await reportUnsubmittedApplications()

    expect(publishedEvents()[0].eventData.applications[0]).not.toHaveProperty('applicationId')
  })

  test('publishes an empty list when there are no drafts', async () => {
    await reportUnsubmittedApplications()

    expect(publishedEvents()[0].eventData).toEqual({
      eventType: 'UNSUBMITTED_APPLICATIONS',
      snapshotId: expect.any(String),
      batchNumber: 1,
      batchCount: 1,
      applications: []
    })
    expect(recordReportingRun).toHaveBeenCalled()
  })

  test('splits more than 500 drafts into batches that share a snapshotId', async () => {
    findDraftApplicationsForReporting.mockResolvedValue(
      Array.from({ length: 1001 }, (_, index) => draft(`REF-${index}`))
    )

    await reportUnsubmittedApplications()

    const batches = publishedEvents().map(({ eventData }) => eventData)
    expect(batches.map(({ applications }) => applications.length)).toEqual([500, 500, 1])
    expect(batches.map(({ batchNumber }) => batchNumber)).toEqual([1, 2, 3])
    expect(batches.map(({ batchCount }) => batchCount)).toEqual([3, 3, 3])
    expect(new Set(batches.map(({ snapshotId }) => snapshotId)).size).toBe(1)
    expect(batches[2].applications[0].applicationId).toBe('REF-1000')
  })

  test('publishes nothing when another instance holds the lock', async () => {
    lockReportingTask.mockResolvedValue(null)

    await reportUnsubmittedApplications()

    expect(send).not.toHaveBeenCalled()
    expect(recordReportingRun).not.toHaveBeenCalled()
    expect(log).toHaveBeenCalledWith(LogCodes.REPORTING.SNAPSHOT_SKIPPED, { reason: 'another instance is publishing' })
    expect(metricsCounter).not.toHaveBeenCalled()
  })

  test("publishes nothing when today's snapshot is already published", async () => {
    hasReportingRun.mockResolvedValue(true)

    await reportUnsubmittedApplications()

    expect(hasReportingRun).toHaveBeenCalledWith('unsubmitted-applications:2026-12-15')
    expect(send).not.toHaveBeenCalled()
    expect(recordReportingRun).not.toHaveBeenCalled()
    expect(lock.free).toHaveBeenCalled()
  })

  test('does not record the day when publishing fails, so a later run retries', async () => {
    send.mockRejectedValue(new Error('SNS unavailable'))

    await reportUnsubmittedApplications()

    expect(recordReportingRun).not.toHaveBeenCalled()
    expect(log).toHaveBeenCalledWith(LogCodes.REPORTING.SNAPSHOT_FAILED, {
      errorName: 'Error',
      errorMessage: 'SNS unavailable'
    })
    expect(lock.free).toHaveBeenCalled()
    expect(metricsCounter).toHaveBeenCalledWith('reporting-snapshot-failed')
  })

  test('reports the snapshot as published when the run cannot be recorded afterwards', async () => {
    recordReportingRun.mockRejectedValue(new Error('Mongo unavailable'))

    await reportUnsubmittedApplications()

    expect(send).toHaveBeenCalled()
    expect(log).toHaveBeenCalledWith(LogCodes.REPORTING.RUN_NOT_RECORDED, {
      errorName: 'Error',
      errorMessage: 'Mongo unavailable'
    })
    expect(log).toHaveBeenCalledWith(LogCodes.REPORTING.SNAPSHOT_PUBLISHED, expect.anything())
    expect(log).not.toHaveBeenCalledWith(LogCodes.REPORTING.SNAPSHOT_FAILED, expect.anything())
    expect(metricsCounter).toHaveBeenCalledWith('reporting-snapshot-published')
    expect(metricsCounter).not.toHaveBeenCalledWith('reporting-snapshot-failed')
  })

  test('logs a lock that cannot be released', async () => {
    lock.free.mockRejectedValue(new Error('Mongo unavailable'))

    await expect(reportUnsubmittedApplications()).resolves.toBeUndefined()

    expect(log).toHaveBeenCalledWith(LogCodes.REPORTING.LOCK_NOT_RELEASED, {
      errorName: 'Error',
      errorMessage: 'Mongo unavailable'
    })
  })

  test('leaves out drafts that do not meet the reporting contract, logs them as counts and publishes the rest', async () => {
    findDraftApplicationsForReporting.mockResolvedValue([
      draft('GOOD-1'),
      { ...draft('BROKEN-1'), grantVersion: undefined },
      { ...draft('BROKEN-2'), grantCode: 'sfi', grantVersion: undefined, createdAt: undefined },
      draft('GOOD-2')
    ])

    await reportUnsubmittedApplications()

    const [event] = publishedEvents()
    expect(event.eventData.applications.map(({ applicationId }) => applicationId)).toEqual(['GOOD-1', 'GOOD-2'])
    expect(log).toHaveBeenCalledWith(LogCodes.REPORTING.DRAFTS_SKIPPED, {
      skippedCount: 2,
      countsByScheme: 'woodland:1,sfi:1',
      countsByReason: 'grantVersion any.required:2,createdAt any.required:1'
    })
    expect(JSON.stringify(log.mock.calls)).not.toContain('BROKEN')
    expect(log).toHaveBeenCalledWith(LogCodes.REPORTING.SNAPSHOT_PUBLISHED, {
      applicationCount: 2,
      skippedCount: 2,
      eventCount: 1,
      countsByScheme: 'woodland:2'
    })
    expect(recordReportingRun).toHaveBeenCalled()
    expect(metricsCounter).toHaveBeenCalledWith('reporting-drafts-skipped', 2)
  })
})
