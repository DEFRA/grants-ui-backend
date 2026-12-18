import { randomUUID } from 'node:crypto'
import { SNSClient } from '@aws-sdk/client-sns'
import { UNSUBMITTED_APPLICATIONS } from '@defra/grants-reporting-publisher'
import { publishReportingEvent } from '@defra/grants-reporting-publisher/publish'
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

function toEvents(applications) {
  if (applications.length <= MAX_APPLICATIONS_PER_EVENT) {
    return [{ eventData: { eventType: UNSUBMITTED_APPLICATIONS, applications } }]
  }

  const snapshotId = randomUUID()
  const batchCount = Math.ceil(applications.length / MAX_APPLICATIONS_PER_EVENT)
  const events = []
  for (let start = 0; start < applications.length; start += MAX_APPLICATIONS_PER_EVENT) {
    events.push({
      eventData: {
        eventType: UNSUBMITTED_APPLICATIONS,
        snapshotId,
        batchNumber: events.length + 1,
        batchCount,
        applications: applications.slice(start, start + MAX_APPLICATIONS_PER_EVENT)
      }
    })
  }
  return events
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
    const events = toEvents(drafts.map(toReportedApplication))

    const endpointUrl = config.get('aws.endpointUrl')
    const publisherConfig = {
      snsClient: new SNSClient({
        region: config.get('aws.region'),
        ...(endpointUrl ? { endpoint: endpointUrl } : {})
      }),
      sns: { topicArn: config.get('reporting.snsTopicArn') },
      application: config.get('serviceName'),
      generateCorrelationId: true
    }
    for (const event of events) {
      await publishReportingEvent(event, publisherConfig)
    }
    await recordReportingRun(runId)

    const draftsByScheme = Object.groupBy(drafts, (draft) => draft.grantCode)
    log(LogCodes.REPORTING.SNAPSHOT_PUBLISHED, {
      applicationCount: drafts.length,
      eventCount: events.length,
      countsByScheme: Object.entries(draftsByScheme)
        .map(([scheme, schemeDrafts]) => `${scheme}:${schemeDrafts.length}`)
        .join(',')
    })
    await metricsCounter('reporting-snapshot-published')
  } catch (err) {
    log(LogCodes.REPORTING.SNAPSHOT_FAILED, { errorName: err.name, errorMessage: err.message })
    await metricsCounter('reporting-snapshot-failed')
  } finally {
    await lock?.free()
  }
}
