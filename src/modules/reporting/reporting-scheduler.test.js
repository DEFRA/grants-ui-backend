import cron from 'node-cron'
import { config } from '../../config.js'
import { log, LogCodes } from '../../common/helpers/logging/log.js'
import { reportingScheduler } from './reporting-scheduler.js'
import { reportUnsubmittedApplications } from './unsubmitted-applications-report.js'

jest.mock('node-cron', () => ({
  schedule: jest.fn(),
  validate: jest.requireActual('node-cron').validate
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

jest.mock('./unsubmitted-applications-report.js', () => ({
  reportUnsubmittedApplications: jest.fn()
}))

function startServerWith(configValues) {
  config.get.mockImplementation((key) => configValues[key])
  const handlers = {}
  const server = {
    events: { on: (event, handler) => (handlers[event] = handler) },
    ext: (event, handler) => (handlers[event] = handler)
  }
  reportingScheduler.register(server)
  handlers.start()
  return handlers
}

beforeEach(() => {
  jest.clearAllMocks()
})

describe('reportingScheduler', () => {
  test('does not schedule the report when no topic is configured', async () => {
    const handlers = startServerWith({ 'reporting.snsTopicArn': '' })

    expect(cron.schedule).not.toHaveBeenCalled()
    expect(log).toHaveBeenCalledWith(LogCodes.REPORTING.DISABLED, {
      reason: 'REPORTING_EVENTS_SNS_TOPIC_ARN is not set'
    })
    await expect(handlers.onPreStop()).resolves.toBeUndefined()
  })

  test.each(['', 'not a schedule'])(
    'does not schedule the report when the schedule is %p, and shuts down cleanly',
    async (schedule) => {
      const handlers = startServerWith({
        'reporting.snsTopicArn': 'arn:aws:sns:eu-west-2:000000000000:topic',
        'reporting.unsubmittedApplicationsSchedule': schedule
      })

      expect(cron.schedule).not.toHaveBeenCalled()
      expect(log).toHaveBeenCalledWith(LogCodes.REPORTING.DISABLED, {
        reason: `REPORTING_UNSUBMITTED_APPLICATIONS_SCHEDULE is not a valid cron expression: "${schedule}"`
      })
      await expect(handlers.onPreStop()).resolves.toBeUndefined()
    }
  )

  test('schedules the report in UTC and stops it on shutdown', async () => {
    const task = { stop: jest.fn() }
    cron.schedule.mockReturnValue(task)

    const handlers = startServerWith({
      'reporting.snsTopicArn': 'arn:aws:sns:eu-west-2:000000000000:topic',
      'reporting.unsubmittedApplicationsSchedule': '0 0-4 * * *'
    })

    expect(cron.schedule).toHaveBeenCalledWith('0 0-4 * * *', reportUnsubmittedApplications, {
      timezone: 'UTC',
      noOverlap: true
    })
    expect(log).toHaveBeenCalledWith(LogCodes.REPORTING.SCHEDULED, { schedule: '0 0-4 * * *' })

    await handlers.onPreStop()
    expect(task.stop).toHaveBeenCalled()
  })
})
