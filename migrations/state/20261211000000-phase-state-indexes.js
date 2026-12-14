const STATE_COLLECTION = 'state__grant_application_state'

const SINGLE_APP_INDEX = {
  previousName: 'sbi_1_grantCode_1_grantVersion_1_single_app',
  previousKey: { sbi: 1, grantCode: 1, grantVersion: 1 },
  name: 'sbi_1_grantCode_1_grantVersion_1_phaseCode_1_single_app',
  key: { sbi: 1, grantCode: 1, grantVersion: 1, phaseCode: 1 },
  options: { unique: true, partialFilterExpression: { allowMultipleApplications: false } }
}

const MULTI_APP_INDEX = {
  previousName: 'sbi_1_grantCode_1_applicationRef_1_multi_app',
  previousKey: { sbi: 1, grantCode: 1, applicationRef: 1 },
  name: 'sbi_1_grantCode_1_applicationRef_1_phaseCode_1_multi_app',
  key: { sbi: 1, grantCode: 1, applicationRef: 1, phaseCode: 1 },
  options: { unique: true, partialFilterExpression: { allowMultipleApplications: true } }
}

const LOOKUP_INDEX = {
  previousName: 'sbi_1_grantCode_1_grantVersion_1_applicationRef_1_lookup',
  previousKey: { sbi: 1, grantCode: 1, grantVersion: 1, applicationRef: 1 },
  name: 'sbi_1_grantCode_1_grantVersion_1_applicationRef_1_phaseCode_1_lookup',
  key: { sbi: 1, grantCode: 1, grantVersion: 1, applicationRef: 1, phaseCode: 1 },
  options: {}
}

const INDEXES = [SINGLE_APP_INDEX, MULTI_APP_INDEX, LOOKUP_INDEX]

/**
 * Adds `phaseCode` to the state indexes, so a grant's phases each keep their own state alongside
 * the default phase's.
 *
 * Phase state shares the default phase's `(sbi, grantCode, grantVersion)` and
 * `(sbi, grantCode, applicationRef)` keys, which the unique indexes from
 * `20260924000000-multi-application-indexes.js` would reject. Default-phase documents carry no
 * `phaseCode`, which an index holds as null, so for them the new unique indexes enforce exactly
 * what the previous ones did. The lookup index from `20260930000000-add-application-lookup-index.js`
 * gains `phaseCode` too, as every state read now filters on it.
 *
 * The new indexes are built before the previous ones are dropped, so uniqueness is never
 * unenforced. Without phase state, every existing document is unique under the new keys.
 *
 * @param db {import('mongodb').Db}
 * @param client {import('mongodb').MongoClient}
 * @returns {Promise<void>}
 */
export const up = async (db) => {
  const collection = db.collection(STATE_COLLECTION)
  for (const { name, key, options } of INDEXES) {
    await collection.createIndex(key, { ...options, name })
  }
  for (const { previousName } of INDEXES) {
    await collection.dropIndex(previousName).catch(() => {})
  }
}

/**
 * Restores the previous indexes. Fails while phase state shares a key with default-phase state,
 * which the previous unique indexes cannot hold.
 *
 * @param db {import('mongodb').Db}
 * @param client {import('mongodb').MongoClient}
 * @returns {Promise<void>}
 */
export const down = async (db) => {
  const collection = db.collection(STATE_COLLECTION)
  for (const { previousName, previousKey, options } of INDEXES) {
    await collection.createIndex(previousKey, { ...options, name: previousName })
  }
  for (const { name } of INDEXES) {
    await collection.dropIndex(name).catch(() => {})
  }
}
