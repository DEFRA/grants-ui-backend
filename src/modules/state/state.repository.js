/**
 * State module — MongoDB data access.
 */

/**
 * @typedef {Object} ApplicationLock
 * @property {import('mongodb').ObjectId} _id
 * @property {string} grantCode
 * @property {string} grantVersion
 * @property {string} sbi
 * @property {string} ownerId
 * @property {Date} lockedAt
 * @property {Date} expiresAt
 */

/**
 * @typedef {Object} ApplicationState
 * @property {import('mongodb').ObjectId} _id
 * @property {string} sbi
 * @property {string} grantCode
 * @property {string} grantVersion
 * @property {number} [pinnedMajor]
 * @property {number} [major]
 * @property {number} [minor]
 * @property {number} [patch]
 * @property {boolean} allowMultipleApplications
 * @property {string} [applicationRef]
 * @property {Record<string, unknown>} state
 * @property {Date} createdAt
 * @property {Date} updatedAt
 */

/**
 * @typedef {Object} Submission
 * @property {import('mongodb').ObjectId} _id
 * @property {string} sbi
 * @property {string} grantCode
 * @property {string} grantVersion
 * @property {string} referenceNumber
 * @property {Date} [submittedAt]
 */

import { LockManager } from 'mongo-locks'
import { config } from '../../config.js'
import { log, LogCodes } from '../../common/helpers/logging/log.js'
import { normaliseGrantVersion } from './grant-version.js'

const LOCKS_COLLECTION = 'state__grant_application_locks'
const STATE_COLLECTION = 'state__grant_application_state'
const SUBMISSIONS_COLLECTION = 'state__grant_application_submissions'
const REPORTING_LOCKS_COLLECTION = 'state__reporting_locks'
const REPORTING_RUNS_COLLECTION = 'state__reporting_runs'
const IGNORE_ELEVEN_THOUSAND = 11000

export const APPLICATION_LOCK_TTL_MS = config.get('applicationLock.ttlMs')

/** @type {import('mongodb').Db} */
let stateDb

/**
 * Yields `{ applicationRef }` only when a ref is given, so queries stay
 * unscoped and writes leave the field untouched rather than storing null.
 *
 * @param {string} [applicationRef]
 * @returns {{ applicationRef?: string }}
 */
function applicationRefField(applicationRef) {
  return applicationRef != null ? { applicationRef } : {}
}

/**
 * Initialises the repository with the state database instance.
 *
 * Called once at startup in `server.js` after the mongoDb plugin has registered.
 *
 * @param {import('mongodb').Db} db
 */
export function initStateRepository(db) {
  stateDb = db
}

/**
 * Acquires or refreshes an exclusive lock for an application for a given organisation.
 *
 * Lock acquisition rules:
 *  - Only one user from the same organisation may hold a lock for a given application at a time
 *  - Expired locks may be taken over
 *  - The same user may re-acquire (refresh) their own lock
 *  - If another active user holds the lock, null is returned
 *
 * @param {{ grantCode: string, grantVersion: string, sbi: number|string, ownerId: number|string }} params
 * @returns {Promise<ApplicationLock|null>}
 */
export async function acquireOrRefreshApplicationLock({ grantCode, grantVersion, sbi, ownerId }) {
  const now = new Date()
  const expiresAt = new Date(now.getTime() + APPLICATION_LOCK_TTL_MS)
  const collection = stateDb.collection(LOCKS_COLLECTION)

  const sbiStr = String(sbi)
  const ownerIdStr = String(ownerId)
  const { grantVersion: grantVersionStr } = normaliseGrantVersion(grantVersion)

  try {
    const result = await collection.findOneAndUpdate(
      {
        grantCode,
        grantVersion: grantVersionStr,
        sbi: sbiStr,
        $or: [
          { expiresAt: { $lte: now } }, // expired
          { ownerId: ownerIdStr } // re-entrant
        ]
      },
      {
        $set: {
          grantCode,
          grantVersion: grantVersionStr,
          sbi: sbiStr,
          ownerId: ownerIdStr,
          lockedAt: now,
          expiresAt
        }
      },
      {
        upsert: true,
        returnDocument: 'after'
      }
    )

    if (result) {
      log(LogCodes.APPLICATION_LOCK.ACQUIRED, {
        sbi: sbiStr,
        ownerId: ownerIdStr,
        grantCode,
        grantVersion: grantVersionStr
      })
    }

    return result ?? null
  } catch (err) {
    const isMongoError = err?.name?.startsWith('Mongo')
    log(LogCodes.APPLICATION_LOCK.ACQUISITION_FAILED, {
      sbi: sbiStr,
      ownerId: ownerIdStr,
      grantCode,
      grantVersion: grantVersionStr,
      errorName: err.name,
      errorMessage: err.message,
      errorReason: err.reason,
      errorCode: err.code,
      isMongoError,
      stack: err.stack?.split('\n')[0]
    })

    if (err.code === IGNORE_ELEVEN_THOUSAND) {
      return null
    }
    throw err
  }
}

/**
 * Releases an application lock held by the given user.
 *
 * @param {{ grantCode: string, grantVersion: string, sbi: number|string, ownerId: number|string }} params
 * @returns {Promise<boolean>}
 */
export async function releaseApplicationLock({ grantCode, grantVersion, sbi, ownerId }) {
  const sbiStr = String(sbi)
  const ownerIdStr = String(ownerId)
  const { grantVersion: grantVersionStr } = normaliseGrantVersion(grantVersion)

  try {
    const result = await stateDb.collection(LOCKS_COLLECTION).deleteOne({
      grantCode,
      grantVersion: grantVersionStr,
      sbi: sbiStr,
      ownerId: ownerIdStr
    })

    const deleted = result.deletedCount === 1

    if (deleted) {
      log(LogCodes.APPLICATION_LOCK.RELEASED, {
        sbi: sbiStr,
        ownerId: ownerIdStr,
        grantCode,
        grantVersion: grantVersionStr
      })
    }

    return deleted
  } catch (err) {
    const isMongoError = err?.name?.startsWith('Mongo')
    log(LogCodes.APPLICATION_LOCK.RELEASE_FAILED, {
      sbi: sbiStr,
      ownerId: ownerIdStr,
      grantCode,
      grantVersion: grantVersionStr,
      errorName: err.name,
      errorMessage: err.message,
      errorReason: err.reason,
      errorCode: err.code,
      isMongoError,
      stack: err.stack?.split('\n')[0]
    })
    throw err
  }
}

/**
 * Releases all application locks held by the given user.
 *
 * @param {{ ownerId: number|string }} params
 * @returns {Promise<number>}
 */
export async function releaseAllApplicationLocksForOwner({ ownerId }) {
  const ownerIdStr = String(ownerId)

  try {
    const result = await stateDb.collection(LOCKS_COLLECTION).deleteMany({
      ownerId: ownerIdStr
    })

    if (result.deletedCount > 0) {
      log(LogCodes.APPLICATION_LOCKS.RELEASED, {
        ownerId,
        releasedCount: result.deletedCount
      })
    }

    return result.deletedCount ?? 0
  } catch (err) {
    const isMongoError = err?.name?.startsWith('Mongo')
    log(LogCodes.APPLICATION_LOCKS.RELEASE_FAILED, {
      ownerId: ownerIdStr,
      errorName: err.name,
      errorMessage: err.message,
      errorReason: err.reason,
      errorCode: err.code,
      isMongoError,
      stack: err.stack?.split('\n')[0]
    })
    throw err
  }
}

/**
 * Saves (upserts) application state.
 *
 * Keyed on `(sbi, grantCode, grantVersion)` for single-application grants,
 * or `(sbi, grantCode, applicationRef)` for multi-application ones.
 * `grantVersion` is excluded from the latter because an application's
 * version changes over its lifetime, so keying on it would split the
 * application across versions.
 *
 * `createdAt` is recorded only when the save creates the document: a reopened application is a
 * new document, so the caller passes the start date of the one it supersedes.
 *
 * @param {{ sbi: number|string, grantCode: string, grantVersion: string, state: Record<string, unknown>, allowMultipleApplications?: boolean, applicationRef?: string, createdAt?: Date }} params
 * @returns {Promise<import('mongodb').UpdateResult>}
 */
export async function saveApplicationState({
  sbi,
  grantCode,
  grantVersion,
  state,
  allowMultipleApplications = false,
  applicationRef,
  createdAt
}) {
  const { grantVersion: grantVersionStr, pinnedMajor, major, minor, patch } = normaliseGrantVersion(grantVersion)

  const commonSet = {
    state: {
      ...state,
      ...(state?.submittedAt ? { submittedAt: new Date(state.submittedAt) } : {})
    },
    allowMultipleApplications,
    ...applicationRefField(applicationRef)
  }

  // An upsert inherits its filter's fields, so only the ref-keyed branch has
  // to write the version itself.
  const keyedByRef = {
    filter: { sbi, grantCode, applicationRef },
    setVersion: { grantVersion: grantVersionStr, major, minor, patch },
    setVersionOnInsert: {}
  }
  const keyedByVersion = {
    filter: { sbi, grantCode, grantVersion: grantVersionStr },
    setVersion: {},
    setVersionOnInsert: { major, minor, patch }
  }
  const { filter, setVersion, setVersionOnInsert } = allowMultipleApplications ? keyedByRef : keyedByVersion

  const updateDoc = {
    $set: { ...commonSet, ...setVersion },
    $currentDate: { updatedAt: true },
    $setOnInsert: { createdAt: createdAt ?? new Date(), pinnedMajor, ...setVersionOnInsert }
  }

  try {
    return await stateDb.collection(STATE_COLLECTION).updateOne(filter, updateDoc, { upsert: true })
  } catch (err) {
    const isMongoError = err?.name?.startsWith('Mongo')
    log(LogCodes.STATE.STATE_SAVE_FAILED, {
      sbi,
      grantCode,
      grantVersion,
      errorName: err.name,
      errorMessage: err.message,
      errorReason: err.reason,
      errorCode: err.code,
      isMongoError,
      stack: err.stack?.split('\n')[0]
    })
    throw err
  }
}

/**
 * Retrieves application state.
 *
 * @param {{ sbi: string, grantCode: string, grantVersion: string, applicationRef?: string }} params
 *   `applicationRef` narrows the lookup to one application.
 * @returns {Promise<ApplicationState|null>}
 */
export async function getApplicationState({ sbi, grantCode, grantVersion, applicationRef }) {
  try {
    return await stateDb
      .collection(STATE_COLLECTION)
      .findOne({ sbi, grantCode, grantVersion, ...applicationRefField(applicationRef) })
  } catch (err) {
    const isMongoError = err?.name?.startsWith('Mongo')
    log(LogCodes.STATE.STATE_RETRIEVE_FAILED, {
      sbi,
      grantCode,
      grantVersion,
      errorName: err.name,
      errorMessage: err.message,
      errorReason: err.reason,
      errorCode: err.code,
      isMongoError,
      stack: err.stack?.split('\n')[0]
    })
    throw err
  }
}

/**
 * How many documents (capped at 2) an unscoped delete or patch on `(sbi, grantCode, grantVersion)`
 * would match. More than one is only possible for reference-keyed applications.
 *
 * @param {{ sbi: string, grantCode: string, grantVersion: string }} params
 * @returns {Promise<number>}
 */
export async function countApplicationStatesForVersion({ sbi, grantCode, grantVersion }) {
  return stateDb.collection(STATE_COLLECTION).countDocuments({ sbi, grantCode, grantVersion }, { limit: 2 })
}

/**
 * Deletes application state.
 *
 * @param {{ sbi: string, grantCode: string, grantVersion: string, applicationRef?: string }} params
 *   `applicationRef` selects which application to delete.
 * @returns {Promise<ApplicationState|null>} The deleted document, or null if not found
 */
export async function deleteApplicationState({ sbi, grantCode, grantVersion, applicationRef }) {
  try {
    return await stateDb
      .collection(STATE_COLLECTION)
      .findOneAndDelete({ sbi, grantCode, grantVersion, ...applicationRefField(applicationRef) })
  } catch (err) {
    const isMongoError = err?.name?.startsWith('Mongo')
    log(LogCodes.STATE.STATE_DELETE_FAILED, {
      sbi,
      grantCode,
      grantVersion,
      errorName: err.name,
      errorMessage: err.message,
      errorReason: err.reason,
      errorCode: err.code,
      isMongoError,
      stack: err.stack?.split('\n')[0]
    })
    throw err
  }
}

/**
 * Patches application state (updates applicationStatus field).
 *
 * @param {{ sbi: string, grantCode: string, grantVersion: string, applicationStatus: string, applicationRef?: string }} params
 *   `applicationRef` selects which application to patch.
 * @returns {Promise<ApplicationState|null>} Updated document, or null if not found
 */
export async function patchApplicationState({ sbi, grantCode, grantVersion, applicationStatus, applicationRef }) {
  try {
    return await stateDb.collection(STATE_COLLECTION).findOneAndUpdate(
      { sbi, grantCode, grantVersion, ...applicationRefField(applicationRef) },
      {
        $set: {
          'state.applicationStatus': applicationStatus
        },
        $currentDate: { updatedAt: true }
      },
      { returnDocument: 'after', upsert: false }
    )
  } catch (err) {
    const isMongoError = err?.name?.startsWith('Mongo')
    log(LogCodes.STATE.STATE_PATCH_FAILED, {
      sbi,
      grantCode,
      grantVersion,
      errorName: err.name,
      errorMessage: err.message,
      errorReason: err.reason,
      errorCode: err.code,
      isMongoError,
      stack: err.stack?.split('\n')[0]
    })
    throw err
  }
}

/**
 * Retrieves the highest-semver application state for an (sbi, grantCode) pair.
 *
 * Used when the caller does not know the exact grantVersion.
 *
 * @param {{ sbi: string, grantCode: string, applicationRef?: string }} params
 *   Without `applicationRef`, an SBI holding several applications resolves
 *   to an arbitrary live one; a purged document is returned only when nothing else exists.
 * @returns {Promise<ApplicationState|null>}
 */
export async function getLatestApplicationStateForGrant({ sbi, grantCode, applicationRef }) {
  const latest = (extra = {}) =>
    stateDb
      .collection(STATE_COLLECTION)
      .find({ sbi, grantCode, ...applicationRefField(applicationRef), ...extra })
      .sort({ major: -1, minor: -1, patch: -1 })
      .limit(1)
      .next()

  try {
    // do not shadow a live application with a purged sibling (the applications list
    // hides purged ones). A purged document is only returned when nothing else exists, so a
    // standard grant's purge flow still finds it.
    if (applicationRef == null) {
      return (await latest({ 'state.applicationStatus': { $ne: 'PURGED' } })) ?? (await latest())
    }
    return await latest()
  } catch (err) {
    const isMongoError = err?.name?.startsWith('Mongo')
    log(LogCodes.STATE.STATE_RETRIEVE_FAILED, {
      sbi,
      grantCode,
      errorName: err.name,
      errorMessage: err.message,
      errorReason: err.reason,
      errorCode: err.code,
      isMongoError,
      stack: err.stack?.split('\n')[0]
    })
    throw err
  }
}

/**
 * Updates the version fields of an existing application state document.
 *
 * `pinnedMajor` is intentionally left untouched so the major stays pinned.
 *
 * @param {{ _id: import('mongodb').ObjectId, grantVersion: string, major: number, minor: number, patch: number }} params
 * @returns {Promise<ApplicationState|null>} Updated document, or null if not found
 */
export async function updateApplicationStateVersion({ _id, grantVersion, major, minor, patch }) {
  try {
    return await stateDb.collection(STATE_COLLECTION).findOneAndUpdate(
      { _id },
      {
        $set: { grantVersion, major, minor, patch },
        $currentDate: { updatedAt: true }
      },
      { returnDocument: 'after' }
    )
  } catch (err) {
    const isMongoError = err?.name?.startsWith('Mongo')
    log(LogCodes.STATE.STATE_SAVE_FAILED, {
      grantCode: undefined,
      grantVersion,
      errorName: err.name,
      errorMessage: err.message,
      errorReason: err.reason,
      errorCode: err.code,
      isMongoError,
      stack: err.stack?.split('\n')[0]
    })
    throw err
  }
}

/**
 * Inserts a submission record.
 *
 * @param {Omit<Submission, '_id'>} submission
 * @returns {Promise<import('mongodb').InsertOneResult>}
 */
export async function insertSubmission(submission) {
  try {
    return await stateDb.collection(SUBMISSIONS_COLLECTION).insertOne(submission)
  } catch (err) {
    const isMongoError = err?.name?.startsWith('Mongo')
    log(LogCodes.SUBMISSIONS.SUBMISSIONS_ADD_FAILED, {
      ...submission,
      errorName: err.name,
      errorMessage: err.message,
      errorReason: err.reason,
      errorCode: err.code,
      isMongoError,
      stack: err.stack?.split('\n')[0]
    })
    throw err
  }
}

/**
 * Retrieves submission records matching the given filter.
 *
 * @param {Partial<Submission>} filter
 * @returns {Promise<Submission[]>}
 */
export async function findSubmissions(filter) {
  try {
    return await stateDb.collection(SUBMISSIONS_COLLECTION).find(filter).sort({ submittedAt: -1 }).toArray()
  } catch (err) {
    const isMongoError = err?.name?.startsWith('Mongo')
    log(LogCodes.SUBMISSIONS.SUBMISSIONS_RETRIEVE_FAILED, {
      ...filter,
      errorName: err.name,
      errorMessage: err.message,
      errorReason: err.reason,
      errorCode: err.code,
      isMongoError,
      stack: err.stack?.split('\n')[0]
    })
    throw err
  }
}

/**
 * Reports whether an SBI already holds more than one application for a grant.
 *
 * @param {{ sbi: string, grantCode: string }} params
 * @returns {Promise<boolean>}
 */
export async function hasMultipleApplications({ sbi, grantCode }) {
  const count = await stateDb.collection(STATE_COLLECTION).countDocuments({ sbi, grantCode }, { limit: 2 })

  return count > 1
}

/**
 * Finds all application states for a given grantCode that have not been submitted yet.
 *
 * @param {{ grantCode: string }} params
 * @returns {Promise<ApplicationState[]>}
 */
export async function findUnsubmittedApplicationStates({ grantCode }) {
  return stateDb
    .collection(STATE_COLLECTION)
    .find({
      grantCode,
      'state.applicationStatus': {
        $nin: ['SUBMITTED', 'PURGED']
      }
    })
    .toArray()
}

/**
 * Finds draft applications across all grants, without their answers: applications started and never
 * submitted, plus withdrawn applications the applicant has started again.
 *
 * @returns {Promise<Pick<ApplicationState, 'sbi'|'grantCode'|'grantVersion'|'applicationRef'|'createdAt'|'updatedAt'>[]>}
 */
export async function findDraftApplicationsForReporting() {
  return stateDb
    .collection(STATE_COLLECTION)
    .find(
      {
        $or: [
          { 'state.applicationStatus': null },
          // grants-ui resets a withdrawn single-application document to just its CLEARED status and keeps
          // that status while the applicant starts again, so one holding anything else is a restarted draft.
          {
            'state.applicationStatus': 'CLEARED',
            $expr: { $gt: [{ $size: { $objectToArray: '$state' } }, 1] }
          }
        ]
      },
      { projection: { _id: 0, sbi: 1, grantCode: 1, grantVersion: 1, applicationRef: 1, createdAt: 1, updatedAt: 1 } }
    )
    .toArray()
}

/**
 * Takes a cross-instance lock so only one instance runs a reporting task at a time.
 *
 * @param {string} name
 * @returns {Promise<{ free: () => Promise<boolean> } | null>} `null` when another instance holds the lock
 */
export function lockReportingTask(name) {
  return new LockManager(stateDb.collection(REPORTING_LOCKS_COLLECTION)).lock(name)
}

/**
 * @param {string} runId
 * @returns {Promise<boolean>}
 */
export async function hasReportingRun(runId) {
  // The client reads from secondaries by default, which could miss a run recorded a moment ago.
  const run = await stateDb.collection(REPORTING_RUNS_COLLECTION).findOne({ _id: runId }, { readPreference: 'primary' })
  return run !== null
}

/**
 * @param {string} runId
 * @returns {Promise<void>}
 */
export async function recordReportingRun(runId) {
  await stateDb
    .collection(REPORTING_RUNS_COLLECTION)
    .updateOne({ _id: runId }, { $setOnInsert: { publishedAt: new Date() } }, { upsert: true })
}

/**
 * Deletes all application state documents for an (sbi, grantCode) pair, across every grantVersion.
 *
 * @param {{ sbi: string, grantCode: string }} params
 * @returns {Promise<import('mongodb').DeleteResult>}
 */
export async function deleteAllApplicationStatesForGrant({ sbi, grantCode }) {
  try {
    return await stateDb.collection(STATE_COLLECTION).deleteMany({ sbi, grantCode })
  } catch (err) {
    const isMongoError = err?.name?.startsWith('Mongo')
    log(LogCodes.STATE.STATE_DELETE_FAILED, {
      sbi,
      grantCode,
      errorName: err.name,
      errorMessage: err.message,
      errorReason: err.reason,
      errorCode: err.code,
      isMongoError,
      stack: err.stack?.split('\n')[0]
    })
    throw err
  }
}

/**
 * Deletes all submission records for an (sbi, grantCode) pair.
 *
 * @param {{ sbi: string, grantCode: string }} params
 * @returns {Promise<import('mongodb').DeleteResult>}
 */
export async function deleteAllSubmissionsForGrant({ sbi, grantCode }) {
  try {
    return await stateDb.collection(SUBMISSIONS_COLLECTION).deleteMany({ sbi, grantCode })
  } catch (err) {
    const isMongoError = err?.name?.startsWith('Mongo')
    log(LogCodes.SUBMISSIONS.SUBMISSIONS_RETRIEVE_FAILED, {
      sbi,
      grantCode,
      errorName: err.name,
      errorMessage: err.message,
      errorReason: err.reason,
      errorCode: err.code,
      isMongoError,
      stack: err.stack?.split('\n')[0]
    })
    throw err
  }
}

/**
 * Deletes all application locks for an (sbi, grantCode) pair, across every grantVersion.
 *
 * @param {{ sbi: string, grantCode: string }} params
 * @returns {Promise<import('mongodb').DeleteResult>}
 */
export async function deleteAllApplicationLocksForGrant({ sbi, grantCode }) {
  try {
    return await stateDb.collection(LOCKS_COLLECTION).deleteMany({ sbi, grantCode })
  } catch (err) {
    const isMongoError = err?.name?.startsWith('Mongo')
    log(LogCodes.APPLICATION_LOCK.RELEASE_FAILED, {
      sbi,
      grantCode,
      errorName: err.name,
      errorMessage: err.message,
      errorReason: err.reason,
      errorCode: err.code,
      isMongoError,
      stack: err.stack?.split('\n')[0]
    })
    throw err
  }
}

/**
 * Purges application states for a given grantCode by marking them as PURGED.
 *
 * @param {import('mongodb').ObjectId[]} ids
 * @returns {Promise<import('mongodb').UpdateResult>}
 */
export async function purgeApplicationStates(ids) {
  return stateDb.collection(STATE_COLLECTION).updateMany(
    {
      _id: { $in: ids }
    },
    {
      $set: {
        'state.applicationStatus': 'PURGED'
      },
      $currentDate: {
        updatedAt: true
      }
    }
  )
}

/**
 * Lists application metadata for one SBI and grant across grant versions.
 * Answers are deliberately excluded from the selector response.
 *
 * @param {{ sbi: string, grantCode: string }} params
 * @returns {Promise<ApplicationState[]>}
 */
export async function listApplicationStates({ sbi, grantCode }) {
  return stateDb
    .collection(STATE_COLLECTION)
    .find(
      { sbi, grantCode, 'state.applicationStatus': { $ne: 'PURGED' } },
      {
        projection: {
          _id: 0,
          applicationRef: 1,
          grantVersion: 1,
          pinnedMajor: 1,
          major: 1,
          allowMultipleApplications: 1,
          createdAt: 1,
          updatedAt: 1,
          'state.applicationStatus': 1,
          'state.submittedAt': 1,
          'state.previousReferenceNumber': 1
        }
      }
    )
    .sort({ createdAt: -1, applicationRef: 1 })
    .toArray()
}
