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
        log(LogCodes.REPORTING.SNAPSHOT_SKIPPED, { reason: 'REPORTING_EVENTS_SNS_TOPIC_ARN is not set' })
        return
      }

      task = cron.schedule(config.get('reporting.unsubmittedApplicationsSchedule'), reportUnsubmittedApplications, {
        timezone: 'UTC'
      })
    })

    server.ext('onPreStop', async () => {
      await task?.stop()
    })
  }
}
