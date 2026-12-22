import { randomUUID } from 'node:crypto'
import { SNSClient } from '@aws-sdk/client-sns'
import { UNSUBMITTED_APPLICATIONS } from '@defra/grants-reporting-publisher'
import { publishReportingEvent } from '@defra/grants-reporting-publisher/publish'
import { eventSchema } from '@defra/grants-reporting-publisher/schema'
import { config } from '../../config.js'
import { log, LogCodes } from '../../common/helpers/logging/log.js'
import { metricsCounter } from '../../common/helpers/metrics.js'
import {
  findDraftApplicationsForReporting,
  hasReportingRun,
  lockReportingTask,
  recordReportingRun
} from '../state/state.repository.js'

// An SNS message is limited to 256 KB; 500 applications is about 90 KB.
const MAX_APPLICATIONS_PER_EVENT = 500

let snsClient

function getSnsClient() {
  if (snsClient) {
    return snsClient
  }
  const endpointUrl = config.get('aws.endpointUrl')
  snsClient = new SNSClient({
    region: config.get('aws.region'),
    ...(endpointUrl ? { endpoint: endpointUrl } : {}),
    // The SDK has no timeout by default: a hung publish would keep the lock, so every instance would skip.
    requestHandler: { connectionTimeout: 5_000, requestTimeout: 10_000, throwOnRequestTimeout: true }
  })
  return snsClient
}

function toReportedApplication(draft) {
  return {
    applicationType: draft.grantCode,
    ...(draft.applicationRef && { applicationId: draft.applicationRef }),
    sbi: draft.sbi,
    grantVersion: draft.grantVersion,
    createdAt: draft.createdAt,
    lastModifiedAt: draft.updatedAt
  }
}

const eventDataSchema = eventSchema.extract('eventData')

// One draft that breaks the contract would fail its whole event every day until the data is fixed,
// so each draft is checked on its own and left out if it fails.
function contractErrors(application) {
  const { error } = eventDataSchema.validate(
    { eventType: UNSUBMITTED_APPLICATIONS, applications: [application] },
    { abortEarly: false }
  )
  // The field and the rule it broke, not Joi's message, which can quote the failing value.
  return error?.details.map((detail) => `${detail.context.key} ${detail.type}`)
}

function countsBy(items, keyOf) {
  return Object.entries(Object.groupBy(items, keyOf))
    .map(([key, group]) => `${key}:${group.length}`)
    .join(',')
}

function toEvents(applications) {
  const snapshotId = randomUUID()
  const batchCount = Math.max(1, Math.ceil(applications.length / MAX_APPLICATIONS_PER_EVENT))
  return Array.from({ length: batchCount }, (_, index) => ({
    eventData: {
      eventType: UNSUBMITTED_APPLICATIONS,
      snapshotId,
      batchNumber: index + 1,
      batchCount,
      applications: applications.slice(index * MAX_APPLICATIONS_PER_EVENT, (index + 1) * MAX_APPLICATIONS_PER_EVENT)
    }
  }))
}

/**
 * Publishes today's snapshot of draft applications, once across all instances.
 */
export async function reportUnsubmittedApplications() {
  let lock

  try {
    lock = await lockReportingTask('reportUnsubmittedApplications')
    if (!lock) {
      log(LogCodes.REPORTING.SNAPSHOT_SKIPPED, { reason: 'another instance is publishing' })
      return
    }

    const today = new Date().toISOString().slice(0, 10)
    const runId = `unsubmitted-applications:${today}`
    if (await hasReportingRun(runId)) {
      log(LogCodes.REPORTING.SNAPSHOT_SKIPPED, { reason: 'already published today' })
      return
    }

    const drafts = await findDraftApplicationsForReporting()
    const reportedDrafts = []
    const reportedApplications = []
    const skippedDrafts = []
    const skipReasons = []
    for (const draft of drafts) {
      const application = toReportedApplication(draft)
      const errors = contractErrors(application)
      if (errors) {
        skippedDrafts.push(draft)
        skipReasons.push(...errors)
      } else {
        reportedDrafts.push(draft)
        reportedApplications.push(application)
      }
    }
    if (skippedDrafts.length > 0) {
      log(LogCodes.REPORTING.DRAFTS_SKIPPED, {
        skippedCount: skippedDrafts.length,
        countsByScheme: countsBy(skippedDrafts, (draft) => draft.grantCode),
        countsByReason: countsBy(skipReasons, (reason) => reason)
      })
    }
    const events = toEvents(reportedApplications)

    const publisherConfig = {
      snsClient: getSnsClient(),
      sns: { topicArn: config.get('reporting.snsTopicArn') },
      application: config.get('serviceName'),
      generateCorrelationId: true
    }
    for (const event of events) {
      await publishReportingEvent(event, publisherConfig)
    }
    await recordReportingRun(runId).catch((err) =>
      log(LogCodes.REPORTING.RUN_NOT_RECORDED, { errorName: err.name, errorMessage: err.message })
    )

    log(LogCodes.REPORTING.SNAPSHOT_PUBLISHED, {
      applicationCount: reportedDrafts.length,
      skippedCount: skippedDrafts.length,
      eventCount: events.length,
      countsByScheme: countsBy(reportedDrafts, (draft) => draft.grantCode)
    })
    await metricsCounter('reporting-snapshot-published')
    if (skippedDrafts.length > 0) {
      await metricsCounter('reporting-drafts-skipped', skippedDrafts.length)
    }
  } catch (err) {
    log(LogCodes.REPORTING.SNAPSHOT_FAILED, { errorName: err.name, errorMessage: err.message })
    await metricsCounter('reporting-snapshot-failed')
  } finally {
    await lock
      ?.free()
      .catch((err) => log(LogCodes.REPORTING.LOCK_NOT_RELEASED, { errorName: err.name, errorMessage: err.message }))
  }
}
