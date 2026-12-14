import { upsertDefinition } from '../config.repository.js'
import { getYamlObject } from '../../../common/helpers/s3.js'
import { buildFormDefinition } from './transform.js'
import { log, LogCodes } from '../../../common/helpers/logging/log.js'

const YAML_EXTENSION = '.yaml'
const ALLOWLIST_FILE_NAME = `allowlist${YAML_EXTENSION}`

/**
 * Finds the phase files of a version: every yaml directly in its grants-ui folder other than the default phase
 * (named after the grant) and the allowlist. A phase's code is its file name without the extension.
 *
 * @param {string[]} manifest
 * @param {string} grantsUiFolder - `{grantCode}/{version}/grants-ui/`
 * @param {string} grantCode
 * @returns {Array<[phaseCode: string, path: string]>}
 */
function findPhasePaths(manifest, grantsUiFolder, grantCode) {
  const nonPhaseFileNames = new Set([`${grantCode}${YAML_EXTENSION}`, ALLOWLIST_FILE_NAME])
  return manifest.flatMap((path) => {
    const fileName = path.startsWith(grantsUiFolder) ? path.slice(grantsUiFolder.length) : ''
    const isPhaseFile = fileName.endsWith(YAML_EXTENSION) && !fileName.includes('/') && !nonPhaseFileNames.has(fileName)
    return isPhaseFile ? [[fileName.slice(0, -YAML_EXTENSION.length), path]] : []
  })
}

/**
 * Fetches every phase definition from S3, keyed by phaseCode.
 *
 * @param {string} bucket
 * @param {Array<[phaseCode: string, path: string]>} phasePaths
 * @returns {Promise<Record<string, Record<string, unknown>>>}
 */
async function fetchPhases(bucket, phasePaths) {
  const phases = await Promise.all(
    phasePaths.map(async ([phaseCode, path]) => [phaseCode, await getYamlObject(bucket, path)])
  )
  return Object.fromEntries(phases)
}

/**
 * Fetches a form definition and its phase definitions from S3, transforms them, and upserts them into Mongo.
 *
 * @param {Object} params
 * @param {string} params.grantCode
 * @param {string} params.version
 * @param {string} params.bucket - S3 bucket containing the manifest objects
 * @param {string} [params.status]
 * @param {string[]} params.manifest
 * @param {Date} [params.updatedAt]
 * @returns {Promise<void>}
 */
export async function ingestVersion({ grantCode, version, bucket, status, manifest, updatedAt }) {
  if (!grantCode || !version || !bucket) {
    log(LogCodes.CONFIG.INGEST_MISSING_PARAMS, { grantCode, version, bucket })
    return
  }
  if (!Array.isArray(manifest) || manifest.length === 0) {
    log(LogCodes.CONFIG.INGEST_EMPTY_MANIFEST, { grantCode, version })
    return
  }

  const grantsUiFolder = `${grantCode}/${version}/grants-ui/`
  const grantDefinitionPath = manifest.find((path) => path === `${grantsUiFolder}${grantCode}${YAML_EXTENSION}`)
  if (!grantDefinitionPath) {
    log(LogCodes.CONFIG.INGEST_MANIFEST_MISSING_ENTRY, { grantCode, version })
    return
  }

  const [definition, phases] = await Promise.all([
    getYamlObject(bucket, grantDefinitionPath),
    fetchPhases(bucket, findPhasePaths(manifest, grantsUiFolder, grantCode))
  ])
  const formDefinition = buildFormDefinition({ grantCode, version, status, definition, phases, updatedAt })

  await upsertDefinition(formDefinition)

  log(LogCodes.CONFIG.INGEST_UPSERTED, { grantCode, version, status: formDefinition.status, grantDefinitionPath })
}
