/**
 * Config service — business logic layer between routes and the repository.
 * Business rules (e.g. resolving the correct form definition version to serve based on application state) go here.
 */

/**
 * @typedef {import('./config.repository.js').FormDefinition} FormDefinition
 */

import {
  resolveLatestVersion as repoResolveLatestVersion,
  resolveLatestVersionWithinMajor as repoResolveLatestVersionWithinMajor,
  resolveLatestStageVersionWithinMajor as repoResolveLatestStageVersionWithinMajor,
  getDefinition as repoGetDefinition
} from './config.repository.js'

/**
 * Returns the latest live FormDefinition for a grant: overall, or within `major` when given, which is the
 * version an application pinned to that major is served under.
 *
 * @param {string} grantCode
 * @param {{ major?: number }} [options]
 * @returns {Promise<FormDefinition|null>}
 */
export function resolveLatestVersion(grantCode, { major } = {}) {
  return major === undefined
    ? repoResolveLatestVersion(grantCode)
    : repoResolveLatestVersionWithinMajor(grantCode, major)
}

/**
 * Returns the latest live FormDefinition within a pinned major version.
 *
 * @param {string} grantCode
 * @param {number} pinnedMajor
 * @returns {Promise<FormDefinition|null>}
 */
export function resolveLatestVersionWithinMajor(grantCode, pinnedMajor) {
  return repoResolveLatestVersionWithinMajor(grantCode, pinnedMajor)
}

/**
 * Returns the selected stage and grant metadata from the latest live version within a pinned major.
 * @param {string} grantCode
 * @param {number} pinnedMajor
 * @param {string} stageCode
 * @returns {Promise<import('./config.repository.js').StageDefinitionDocument|null>}
 */
export function resolveLatestStageVersionWithinMajor(grantCode, pinnedMajor, stageCode) {
  return repoResolveLatestStageVersionWithinMajor(grantCode, pinnedMajor, stageCode)
}

/**
 * Returns the FormDefinition for an exact semver version.
 *
 * @param {string} grantCode
 * @param {number} major
 * @param {number} minor
 * @param {number} patch
 * @returns {Promise<FormDefinition|null>}
 */
export function getDefinition(grantCode, major, minor, patch) {
  return repoGetDefinition(grantCode, major, minor, patch)
}
