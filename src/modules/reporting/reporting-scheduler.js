import cron from 'node-cron'
import { config } from '../../config.js'
import { log, LogCodes } from '../../common/helpers/logging/log.js'
import { reportUnsubmittedApplications } from './unsubmitted-applications-report.js'

// Bounded so a hung publish cannot hold up shutdown.
const WAIT_FOR_RUNNING_REPORT_MS = 8000

/**
 * Hapi plugin that publishes the daily snapshot of unsubmitted applications on a schedule.
 * @type {import('@hapi/hapi').Plugin<void>}
 */
export const reportingScheduler = {
  name: 'reporting-scheduler',
  register(server) {
    let task
    let runningReport = Promise.resolve()

    server.events.on('start', () => {
      if (!config.get('reporting.snsTopicArn')) {
        log(LogCodes.REPORTING.DISABLED, { reason: 'REPORTING_EVENTS_SNS_TOPIC_ARN is not set' })
        return
      }

      const schedule = config.get('reporting.unsubmittedApplicationsSchedule')
      if (!cron.validate(schedule)) {
        log(LogCodes.REPORTING.SCHEDULE_INVALID, { schedule })
        return
      }

      task = cron.schedule(
        schedule,
        () => {
          runningReport = reportUnsubmittedApplications()
          return runningReport
        },
        { timezone: 'UTC', noOverlap: true }
      )
      log(LogCodes.REPORTING.SCHEDULED, { schedule })
    })

    // Waits for a run in progress before the Mongo client is closed on 'stop', so it is not cut off halfway.
    server.ext('onPreStop', async () => {
      if (!task) {
        return
      }
      await task.stop()
      const timeout = new Promise((resolve) => setTimeout(resolve, WAIT_FOR_RUNNING_REPORT_MS).unref())
      await Promise.race([runningReport, timeout])
    })
  }
}
