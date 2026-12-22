/**
 * State service — business logic layer between routes/middleware and the repository.
 * Business rules (e.g. form definition version upgrade on state retrieval, lock policy enforcement) go here.
 */

/**
 * @typedef {import('./state.repository.js').ApplicationLock} ApplicationLock
 * @typedef {import('./state.repository.js').ApplicationState} ApplicationState
 * @typedef {import('./state.repository.js').Submission} Submission
 * @typedef {import('../config/config.repository.js').FormDefinition} FormDefinition
 */

import Boom from '@hapi/boom'
import semver from 'semver'
import {
  acquireOrRefreshApplicationLock as repoAcquireOrRefreshApplicationLock,
  releaseApplicationLock as repoReleaseApplicationLock,
  releaseAllApplicationLocksForOwner as repoReleaseAllApplicationLocksForOwner,
  saveApplicationState as repoSaveApplicationState,
  getApplicationState as repoGetApplicationState,
  deleteApplicationState as repoDeleteApplicationState,
  patchApplicationState as repoPatchApplicationState,
  insertSubmission as repoInsertSubmission,
  findSubmissions as repoFindSubmissions,
  getLatestApplicationStateForGrant as repoGetLatestApplicationStateForGrant,
  hasMultipleApplications as repoHasMultipleApplications,
  listApplicationStates as repoListApplicationStates,
  updateApplicationStateVersion as repoUpdateApplicationStateVersion,
  findUnsubmittedApplicationStates as repoFindUnsubmittedApplicationStates,
  purgeApplicationStates as repoPurgeApplicationStates,
  deleteAllApplicationStatesForGrant as repoDeleteAllApplicationStatesForGrant,
  deleteAllSubmissionsForGrant as repoDeleteAllSubmissionsForGrant,
  deleteAllApplicationLocksForGrant as repoDeleteAllApplicationLocksForGrant,
  countApplicationStatesForVersion as repoCountApplicationStatesForVersion,
  getApplicationStage,
  getStageForApplication,
  createApplicationStage,
  saveApplicationStage,
  resetApplicationStage as repoResetApplicationStage,
  deleteApplicationStagesForGrant
} from './state.repository.js'
import { normaliseGrantVersion } from './grant-version.js'
import {
  resolveLatestVersion,
  resolveLatestVersionWithinMajor,
  resolveLatestStageVersionWithinMajor,
  getDefinition
} from '../config/config.service.js'
import { log, LogCodes } from '../../common/helpers/logging/log.js'

const APPLICATION_REF_FIELD = '$$__referenceNumber'
const APPLICATION_STAGE_NOT_FOUND = 'Application stage not found'

export { APPLICATION_LOCK_TTL_MS } from './state.repository.js'

/**
 * Acquires or refreshes an exclusive lock for an application for a given organisation.
 *
 * @param {{ grantCode: string, grantVersion: string, sbi: number|string, ownerId: number|string }} params
 * @returns {Promise<ApplicationLock|null>} Lock document if acquired, otherwise null
 */
export function acquireOrRefreshApplicationLock({ grantCode, grantVersion, sbi, ownerId }) {
  return repoAcquireOrRefreshApplicationLock({ grantCode, grantVersion, sbi, ownerId })
}

/**
 * Releases an application lock held by the given user.
 *
 * @param {{ grantCode: string, grantVersion: string, sbi: number|string, ownerId: number|string }} params
 * @returns {Promise<boolean>} True if the lock was released, false otherwise
 */
export function releaseApplicationLock({ grantCode, grantVersion, sbi, ownerId }) {
  return repoReleaseApplicationLock({ grantCode, grantVersion, sbi, ownerId })
}

/**
 * Releases all application locks held by the given user.
 *
 * @param {{ ownerId: number|string }} params
 * @returns {Promise<number>} Number of locks released
 */
export function releaseAllApplicationLocksForOwner({ ownerId }) {
  return repoReleaseAllApplicationLocksForOwner({ ownerId })
}

/**
 * Saves (upserts) the application state for a given grant and SBI.
 *
 * Resolves `allowMultipleApplications` from the grant's config (see
 * {@link resolveAllowMultipleApplications}) and extracts `applicationRef`
 * from the incoming state payload's `$$__referenceNumber`, generated
 * client-side by grants-ui for every application. For standard schemes
 * (`allowMultipleApplications` false) neither affects how the save is
 * targeted: behaviour is unchanged from before these fields existed.
 *
 * @param {{ sbi: number|string, grantCode: string, grantVersion: string, state: Record<string, unknown>, createdAt?: Date, stageRef?: string }} params
 *   `createdAt` is recorded only when the save creates a multi-application document: the start date
 *   a reopened application inherits from the one it supersedes. Dropped for any other save.
 * @returns {Promise<import('mongodb').UpdateResult>}
 * @throws {Boom} 400 when a multi-application grant is saved without a
 *   reference, which cannot be attributed to one of the SBI's applications
 */
export async function saveApplicationState({ sbi, grantCode, grantVersion, state, createdAt, stageRef }) {
  if (stageRef) {
    return saveStageState({ sbi, grantCode, stageRef, state })
  }
  const allowMultipleApplications = await resolveAllowMultipleApplications({ sbi, grantCode, grantVersion })
  const applicationRef = state?.[APPLICATION_REF_FIELD]

  if (allowMultipleApplications && applicationRef == null) {
    log(LogCodes.STATE.STATE_SAVE_MISSING_APPLICATION_REF, { sbi, grantCode, grantVersion })
    throw Boom.badRequest(`Missing ${APPLICATION_REF_FIELD} in state for a multi-application grant`)
  }

  return repoSaveApplicationState({
    sbi,
    grantCode,
    grantVersion,
    state,
    allowMultipleApplications,
    applicationRef,
    createdAt: allowMultipleApplications ? createdAt : undefined
  })
}

async function getLiveOriginalApplication({ sbi, grantCode, applicationRef }) {
  const parent = await repoGetLatestApplicationStateForGrant({ sbi, grantCode, applicationRef })
  return parent?.state?.applicationStatus === 'PURGED' ? null : parent
}

async function saveStageState({ sbi, grantCode, stageRef, state }) {
  const stage = await getApplicationStage({ sbi, grantCode, stageRef })
  if (!stage) {
    throw Boom.notFound(APPLICATION_STAGE_NOT_FOUND)
  }
  const parent = await getLiveOriginalApplication({ sbi, grantCode, applicationRef: stage.originalApplicationRef })
  if (!parent) {
    throw Boom.notFound('Original application not found')
  }

  const result = await saveApplicationStage({ sbi, grantCode, stageRef, state })
  if (!result.matchedCount) {
    throw Boom.notFound(APPLICATION_STAGE_NOT_FOUND)
  }
  return result
}

/**
 * Resets one stage under the active version of the grant it is pinned to.
 * The supplied version is also the version protected by the caller's lock.
 */
export async function resetApplicationStage({ sbi, grantCode, grantVersion, stageRef }) {
  const stage = await getApplicationStage({ sbi, grantCode, stageRef })
  if (!stage) {
    throw Boom.notFound(APPLICATION_STAGE_NOT_FOUND)
  }

  const definition = await resolveLatestStageVersionWithinMajor(grantCode, stage.pinnedMajor, stage.stageCode)
  if (!definition) {
    throw Boom.notFound('Application stage definition not found')
  }
  const { major, minor, patch } = definition
  if (grantVersion !== `${major}.${minor}.${patch}`) {
    throw Boom.conflict('The application stage version has changed')
  }

  const parent = await getLiveOriginalApplication({
    sbi,
    grantCode,
    applicationRef: stage.originalApplicationRef
  })
  if (!parent) {
    throw Boom.notFound('Original application not found')
  }

  const newStageRef = await repoResetApplicationStage(stage, parent)
  if (!newStageRef) {
    throw Boom.notFound(APPLICATION_STAGE_NOT_FOUND)
  }
  return newStageRef
}

/**
 * Resolves whether a grant allows multiple applications per SBI.
 *
 * Prefers the definition for the exact version being saved, falling back to
 * the grant's latest active version when that exact version is not stored
 * (e.g. a version resolved from a definition that has since been superseded,
 * or one that was never ingested). The fallback matters: treating an
 * unresolvable version as single-application would change the document key
 * mid-flight for a multi-application grant and could duplicate an
 * application rather than update it.
 *
 * A grant reverted to single-application does not apply to an SBI that
 * already holds several: switching those saves back to a version-keyed
 * document would let one application overwrite another.
 *
 * @param {{ sbi: number|string, grantCode: string, grantVersion: string }} params
 * @returns {Promise<boolean>}
 */
async function resolveAllowMultipleApplications({ sbi, grantCode, grantVersion }) {
  const { major, minor, patch } = normaliseGrantVersion(grantVersion)
  const definition = (await getDefinition(grantCode, major, minor, patch)) ?? (await resolveLatestVersion(grantCode))

  if (definition?.allowMultipleApplications === true) {
    return true
  }

  const alreadyHasSeveral = await repoHasMultipleApplications({ sbi, grantCode })
  if (alreadyHasSeveral) {
    log(LogCodes.STATE.STATE_MULTIPLE_APPLICATIONS_FLAG_IGNORED, { sbi, grantCode })
  }

  return alreadyHasSeveral
}

/**
 * Retrieves the application state for a given grant and SBI.
 *
 * When `applicationRef` is supplied, the lookup is narrowed to that exact
 * application.
 *
 * @param {{ sbi: number|string, grantCode: string, grantVersion: string, applicationRef?: string }} params
 * @returns {Promise<ApplicationState|null>}
 */
export function getApplicationState({ sbi, grantCode, grantVersion, applicationRef }) {
  return repoGetApplicationState({ sbi, grantCode, grantVersion, applicationRef })
}

/**
 * Deletes the application state for a given grant and SBI.
 *
 * @param {{ sbi: number|string, grantCode: string, grantVersion: string, applicationRef?: string }} params
 * @returns {Promise<ApplicationState|null>} The deleted document, or null if not found
 */
export async function deleteApplicationState({ sbi, grantCode, grantVersion, applicationRef }) {
  await requireApplicationRefForMultiApplication(
    { sbi, grantCode, grantVersion, applicationRef },
    LogCodes.STATE.STATE_DELETE_MISSING_APPLICATION_REF
  )
  return repoDeleteApplicationState({ sbi, grantCode, grantVersion, applicationRef })
}

/**
 * Applies a partial update to the application state for a given grant and SBI.
 *
 * @param {{ sbi: number|string, grantCode: string, grantVersion: string, applicationStatus: string, applicationRef?: string }} params
 * @returns {Promise<ApplicationState|null>} Updated document, or null if not found
 */
export async function patchApplicationState({ sbi, grantCode, grantVersion, applicationStatus, applicationRef }) {
  await requireApplicationRefForMultiApplication(
    { sbi, grantCode, grantVersion, applicationRef },
    LogCodes.STATE.STATE_PATCH_MISSING_APPLICATION_REF
  )
  return repoPatchApplicationState({ sbi, grantCode, grantVersion, applicationStatus, applicationRef })
}

/**
 * Reference-keyed applications can share `(sbi, grantCode, grantVersion)`, so an unscoped
 * delete or patch would hit an arbitrary one: refuse it. A standard grant's version-keyed
 * documents never share that key, so they are unaffected. The count and the write are
 * separate queries, so a save landing between them is not caught; that window is accepted.
 *
 * @param {{ sbi: number|string, grantCode: string, grantVersion: string, applicationRef?: string }} params
 * @param {object} logCode
 * @throws {Boom} 400 when more than one document matches and no applicationRef was given
 */
async function requireApplicationRefForMultiApplication({ sbi, grantCode, grantVersion, applicationRef }, logCode) {
  if (applicationRef != null) {
    return
  }
  if ((await repoCountApplicationStatesForVersion({ sbi, grantCode, grantVersion })) > 1) {
    log(logCode, { sbi, grantCode, grantVersion })
    throw Boom.badRequest('Missing applicationRef: several applications match')
  }
}

/**
 * Records a submission for a given grant application.
 *
 * @param {Omit<Submission, '_id'>} submission
 * @returns {Promise<import('mongodb').InsertOneResult>}
 */
export function insertSubmission(submission) {
  return repoInsertSubmission(submission)
}

/**
 * Retrieves submission records matching the given filter.
 *
 * @param {Partial<Submission>} filter
 * @returns {Promise<Submission[]>}
 */
export function findSubmissions(filter) {
  return repoFindSubmissions(filter)
}

/**
 * Acquires (or refreshes) the application lock for the resolved grantVersion,
 * throwing `Boom.locked` (HTTP 423) when another owner currently holds it.
 *
 * @param {{ grantCode: string, grantVersion: string, sbi: number|string, ownerId: number|string }} params
 * @returns {Promise<void>}
 * @throws {Boom} 423 Locked when the lock is held by another owner
 */
async function acquireLockOrThrow({ grantCode, grantVersion, sbi, ownerId }) {
  const lock = await repoAcquireOrRefreshApplicationLock({ grantCode, grantVersion, sbi, ownerId })
  if (!lock) {
    throw Boom.locked('Another applicant is currently editing this application')
  }
}

/**
 * Resolves the cold-start (no existing state) result for `getStateWithFormDefinition`.
 *
 * Resolves the latest active definition for the grant, acquires the lock against
 * its version, and returns it with `state: null`; the frontend creates the state.
 * No state write occurs.
 *
 * @param {{ grantCode: string, sbi: number|string, ownerId: number|string }} params
 * @returns {Promise<{ definition: FormDefinition, state: null, upgraded: false } | null>}
 *   `null` when no suitable form definition is found
 * @throws {Boom} 423 Locked when another owner holds the lock for the resolved version
 */
async function resolveDefinitionForNewState({ grantCode, sbi, ownerId }) {
  const definition = await resolveLatestVersion(grantCode)
  if (!definition) {
    return null
  }
  const { major, minor, patch } = definition
  const grantVersion = `${major}.${minor}.${patch}`
  await acquireLockOrThrow({ grantCode, grantVersion, sbi, ownerId })
  return { definition, state: null, upgraded: false }
}

/**
 * The grant major a stored application is served under: the one it was pinned to on creation.
 * @param {{ pinnedMajor?: number, major?: number }} document
 * @returns {number | undefined}
 */
function servedMajor({ pinnedMajor, major }) {
  return pinnedMajor ?? major
}

/**
 * Opens a stage by its reference, or finds/creates it for the original application.
 * The stage inherits the original application's pinned major at creation.
 */
async function getStageWithDefinition({
  sbi,
  grantCode,
  ownerId,
  applicationRef,
  stageCode,
  includeDefinition,
  stage
}) {
  const originalApplicationRef = stage?.originalApplicationRef ?? applicationRef
  const parent = await getLiveOriginalApplication({ sbi, grantCode, applicationRef: originalApplicationRef })
  if (!parent) {
    return null
  }

  stage ??= await getStageForApplication({ sbi, grantCode, originalApplicationRef, stageCode })
  const pinnedMajor = stage?.pinnedMajor ?? servedMajor(parent)
  const selectedStageCode = stage?.stageCode ?? stageCode
  const grant = await resolveLatestStageVersionWithinMajor(grantCode, pinnedMajor, selectedStageCode)
  const stageDefinition =
    grant?.stages && Object.hasOwn(grant.stages, selectedStageCode) ? grant.stages[selectedStageCode] : null
  if (!stageDefinition) {
    return null
  }

  const { major, minor, patch, status, updatedAt, allowMultipleApplications } = grant
  const grantVersion = `${major}.${minor}.${patch}`
  await acquireLockOrThrow({ grantCode, grantVersion, sbi, ownerId })

  stage ??= await createApplicationStage(parent, selectedStageCode, pinnedMajor)
  return {
    ...(includeDefinition && {
      definition: {
        grantCode,
        major,
        minor,
        patch,
        status,
        updatedAt,
        allowMultipleApplications,
        definition: stageDefinition
      }
    }),
    state: {
      sbi,
      grantCode,
      grantVersion,
      originalApplicationRef,
      stageCode: selectedStageCode,
      stageRef: stage.stageRef,
      pinnedMajor,
      state: stage.state,
      createdAt: stage.createdAt,
      updatedAt: stage.updatedAt
    },
    upgraded: false
  }
}

/**
 * Returns an application's form definition and its current state together.
 *
 * Orchestrates the state and config domains (config is reached only through its
 * public service API, never its repository) with conditional writes. Because a
 * cold first call cannot yet carry a version-bearing lock token, this endpoint
 * resolves the authoritative grantVersion first and only then acquires/refreshes
 * the application lock against that resolved version (returning 423 on conflict):
 *  - No existing state -> resolve the latest active definition, acquire the lock
 *    against its version, and return it with `state: null`; the frontend creates
 *    the state. No state write occurs.
 *  - Existing state -> resolve the latest active definition within the state's
 *    pinned major, then acquire the lock against the resolved version. If the
 *    resolved version matches the stored `grantVersion`, return the stored state
 *    unchanged (read-only). If it differs, persist the upgraded version fields
 *    and best-effort release the now-orphaned lock on the previous version.
 *
 * The result always carries an `upgraded` flag describing whether a version
 * upgrade was persisted on this call. When `upgraded` is `true`, `fromVersion`
 * and `toVersion` report the previous and new `grantVersion` respectively.
 *
 * When `includeDefinition` is `false`, the caller already holds the form
 * definition locally (e.g. a legacy YAML-sourced form) and only needs the
 * state. In that mode all definition-resolution and version-upgrade work is
 * skipped: the stored state (and its own version) is returned as-is with no
 * `definition` payload, and the lock is acquired against the state's existing
 * version. When no state exists yet, `state` is `null` and no lock is taken.
 *
 * @param {{ sbi: string, grantCode: string, ownerId: number|string, includeDefinition?: boolean, applicationRef?: string, stageCode?: string, stageRef?: string }} params
 *   `includeDefinition` defaults to `true`; pass `false` for state-only reads.
 *   `applicationRef` selects which application to open when the grant allows
 *   several per SBI; omitted, the highest-semver one is returned as before.
 *   `stageRef` selects a non-default stage, or pass the original application
 *   reference and stageCode to open the stage for that application.
 * @returns {Promise<{ definition?: FormDefinition, state: ApplicationState | null, upgraded: boolean, fromVersion?: string, toVersion?: string } | null>}
 *   `null` when no suitable form definition or requested stage is found;
 *   `state` is `null` when no default application state exists yet;
 *   `definition` is omitted when `includeDefinition` is `false`
 * @throws {Boom} 423 Locked when another owner holds the lock for the resolved version
 */
export async function getStateWithFormDefinition({
  sbi,
  grantCode,
  ownerId,
  includeDefinition = true,
  applicationRef,
  stageCode,
  stageRef
}) {
  if (stageRef) {
    const stage = await getApplicationStage({ sbi, grantCode, stageRef })
    return stage ? getStageWithDefinition({ sbi, grantCode, ownerId, includeDefinition, stage }) : null
  }
  if (stageCode) {
    return getStageWithDefinition({ sbi, grantCode, ownerId, applicationRef, stageCode, includeDefinition })
  }

  const existing = await repoGetLatestApplicationStateForGrant({ sbi, grantCode, applicationRef })
  return getDefaultApplicationWithDefinition({ sbi, grantCode, ownerId, includeDefinition, existing })
}

async function getDefaultApplicationWithDefinition({ sbi, grantCode, ownerId, includeDefinition, existing }) {
  // State-only mode: the caller already has the form definition locally, so skip
  // resolving/serialising a definition and the associated version-upgrade work
  // entirely. Return just the stored state and acquire the lock against its own
  // version. With no state yet there is nothing to lock or upgrade.
  if (!includeDefinition) {
    if (!existing) {
      return { state: null, upgraded: false }
    }
    await acquireLockOrThrow({ grantCode, grantVersion: existing.grantVersion, sbi, ownerId })
    return { state: existing, upgraded: false }
  }

  // No state yet: return the latest definition; the frontend creates the state.
  if (!existing) {
    return resolveDefinitionForNewState({ grantCode, sbi, ownerId })
  }

  // Existing state: resolve the latest definition within its pinned major.
  const pinnedMajor = servedMajor(existing)
  const definition = await resolveLatestVersionWithinMajor(grantCode, pinnedMajor)
  if (!definition) {
    return null
  }

  const { major, minor, patch } = definition
  const newGrantVersion = `${major}.${minor}.${patch}`

  // Acquire the lock against the resolved version before any write.
  await acquireLockOrThrow({ grantCode, grantVersion: newGrantVersion, sbi, ownerId })

  // No version change: read-only (most per-request calls land here).
  if (newGrantVersion === existing.grantVersion) {
    return { definition, state: existing, upgraded: false }
  }

  // Version changed: persist the upgrade.
  const state = await repoUpdateApplicationStateVersion({
    _id: existing._id,
    grantVersion: newGrantVersion,
    major,
    minor,
    patch
  })

  log(LogCodes.STATE.STATE_VERSION_UPGRADED, {
    sbi,
    grantCode,
    fromVersion: existing.grantVersion,
    toVersion: newGrantVersion
  })

  // Best-effort release of the now-orphaned lock on the previous version. The
  // new-version lock is already held, so if this fails the old lock simply
  // lingers until its TTL reaps it — never block or fail the upgrade for it.
  try {
    await repoReleaseApplicationLock({
      grantCode,
      grantVersion: existing.grantVersion,
      sbi,
      ownerId
    })
  } catch {
    // Intentionally ignored: the orphaned old-version lock expires via its TTL.
  }

  return {
    definition,
    state,
    upgraded: true,
    fromVersion: existing.grantVersion,
    toVersion: newGrantVersion
  }
}

/**
 * Purges unsubmitted application states for a grant that match a version rule.
 *
 * Retrieves all non-submitted application states for the specified grant,
 * filters them using a semver version rule, and marks matching applications
 * as PURGED.
 *
 * Supported version rules follow standard semver range syntax, for example:
 * - `1.5.0`
 * - `<2.0.0`
 * - `>3.0.1`
 * - `^2.1.0`
 * - `~2.1.0`
 * - `>=2.0.0 <3.0.0`
 *
 * @param {{ grantCode: string, versionRule: string }} params
 * @returns {Promise<number>}
 *   The number of application states successfully marked as PURGED.
 */
export async function purgeApplications({ grantCode, versionRule }) {
  const applications = await repoFindUnsubmittedApplicationStates({
    grantCode
  })

  const idsToPurge = applications
    .filter((application) => semver.satisfies(application.grantVersion, versionRule))
    .map((application) => application._id)

  if (!idsToPurge.length) {
    return 0
  }

  const result = await repoPurgeApplicationStates(idsToPurge)

  return result.modifiedCount
}

/**
 * Deletes all test data for an (sbi, grantCode) pair: application state, submissions,
 * and application locks, across every grantVersion.
 *
 * Intended for use by automated test suites to reset a known test SBI/grantCode
 * between runs; not exposed outside non-production environments.
 *
 * @param {{ sbi: string, grantCode: string }} params
 * @returns {Promise<{ stateDeletedCount: number, submissionsDeletedCount: number, locksDeletedCount: number }>}
 */
export async function clearTestData({ sbi, grantCode }) {
  const [stateResult, submissionsResult, locksResult, stagesResult] = await Promise.all([
    repoDeleteAllApplicationStatesForGrant({ sbi, grantCode }),
    repoDeleteAllSubmissionsForGrant({ sbi, grantCode }),
    repoDeleteAllApplicationLocksForGrant({ sbi, grantCode }),
    deleteApplicationStagesForGrant({ sbi, grantCode })
  ])

  return {
    stateDeletedCount: stateResult.deletedCount + stagesResult.deletedCount,
    submissionsDeletedCount: submissionsResult.deletedCount,
    locksDeletedCount: locksResult.deletedCount
  }
}

/**
 * Returns selector metadata, preserving Grants UI application statuses.
 * The submitted date is taken from the persisted application state.
 *
 * @param {{ sbi: string, grantCode: string }} params
 * @returns {Promise<object[]>}
 */
export async function listApplications({ sbi, grantCode }) {
  const states = await repoListApplicationStates({ sbi, grantCode })

  return states.map((document) => ({
    applicationRef: document.applicationRef,
    referenceNumber: document.applicationRef,
    grantVersion: document.grantVersion,
    pinnedMajor: servedMajor(document) ?? null,
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
    applicationStatus: document.state?.applicationStatus ?? null,
    submittedAt: document.state?.submittedAt ?? null,
    // Only a multi-application document can be a replacement; a single-application grant has one per business.
    previousReferenceNumber: (document.allowMultipleApplications && document.state?.previousReferenceNumber) || null
  }))
}
