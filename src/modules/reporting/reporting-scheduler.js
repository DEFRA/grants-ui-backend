import cron from 'node-cron'
import { config } from '../../config.js'
import { log, LogCodes } from '../../common/helpers/logging/log.js'
import { reportUnsubmittedApplications } from './unsubmitted-applications-report.js'

/**
 * Hapi plugin that publishes the daily snapshot of unsubmitted applications on a schedule.
 * @type {import('@hapi/hapi').Plugin<void>}
 */
export const reportingScheduler = {
  name: 'reporting-scheduler',
  register(server) {
    let task

    server.events.on('start', () => {
      if (!config.get('reporting.snsTopicArn')) {
        log(LogCodes.REPORTING.DISABLED, { reason: 'REPORTING_EVENTS_SNS_TOPIC_ARN is not set' })
        return
      }

      const schedule = config.get('reporting.unsubmittedApplicationsSchedule')
      if (!cron.validate(schedule)) {
        log(LogCodes.REPORTING.DISABLED, {
          reason: `REPORTING_UNSUBMITTED_APPLICATIONS_SCHEDULE is not a valid cron expression: "${schedule}"`
        })
        return
      }

      task = cron.schedule(schedule, reportUnsubmittedApplications, { timezone: 'UTC', noOverlap: true })
      log(LogCodes.REPORTING.SCHEDULED, { schedule })
    })

    server.ext('onPreStop', async () => {
      await task?.stop()
    })
  }
}
