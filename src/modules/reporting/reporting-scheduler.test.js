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

afterEach(() => {
  jest.useRealTimers()
})

const ENABLED = {
  'reporting.snsTopicArn': 'arn:aws:sns:eu-west-2:000000000000:topic',
  'reporting.unsubmittedApplicationsSchedule': '0 0-4 * * *'
}

function scheduledTask() {
  const task = { stop: jest.fn() }
  cron.schedule.mockReturnValue(task)
  return task
}

const runScheduledReport = () => cron.schedule.mock.calls[0][1]()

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
    'logs an error and does not schedule the report when the schedule is %p',
    async (schedule) => {
      const handlers = startServerWith({
        'reporting.snsTopicArn': 'arn:aws:sns:eu-west-2:000000000000:topic',
        'reporting.unsubmittedApplicationsSchedule': schedule
      })

      expect(cron.schedule).not.toHaveBeenCalled()
      expect(log).toHaveBeenCalledWith(LogCodes.REPORTING.SCHEDULE_INVALID, { schedule })
      await expect(handlers.onPreStop()).resolves.toBeUndefined()
    }
  )

  test('schedules the report in UTC without overlapping runs', async () => {
    scheduledTask()

    startServerWith(ENABLED)

    expect(cron.schedule).toHaveBeenCalledWith('0 0-4 * * *', expect.any(Function), {
      timezone: 'UTC',
      noOverlap: true
    })
    expect(log).toHaveBeenCalledWith(LogCodes.REPORTING.SCHEDULED, { schedule: '0 0-4 * * *' })

    await runScheduledReport()
    expect(reportUnsubmittedApplications).toHaveBeenCalled()
  })

  test('on shutdown, stops the schedule and waits for a run in progress to finish', async () => {
    const task = scheduledTask()
    let finishRun
    reportUnsubmittedApplications.mockReturnValue(new Promise((resolve) => (finishRun = resolve)))
    const handlers = startServerWith(ENABLED)
    runScheduledReport()

    let stopped = false
    const stopping = handlers.onPreStop().then(() => (stopped = true))
    await Promise.resolve()

    expect(task.stop).toHaveBeenCalled()
    expect(stopped).toBe(false)

    finishRun()
    await stopping
    expect(stopped).toBe(true)
  })

  test('on shutdown, stops waiting for a run that does not finish within 8 seconds', async () => {
    jest.useFakeTimers()
    scheduledTask()
    reportUnsubmittedApplications.mockReturnValue(new Promise(() => {}))
    const handlers = startServerWith(ENABLED)
    runScheduledReport()

    const stopping = handlers.onPreStop()
    await jest.advanceTimersByTimeAsync(8000)

    await expect(stopping).resolves.toBeUndefined()
  })

  test('on shutdown with no run in progress, stops straight away', async () => {
    const task = scheduledTask()
    const handlers = startServerWith(ENABLED)

    await handlers.onPreStop()

    expect(task.stop).toHaveBeenCalled()
  })
})
