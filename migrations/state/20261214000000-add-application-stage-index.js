const COLLECTION = 'state__grant_application_stages'
const INDEX = 'original_application_stage'

export async function up(db) {
  await db
    .collection(COLLECTION)
    .createIndex({ originalApplicationRef: 1, sbi: 1, grantCode: 1, stageCode: 1 }, { name: INDEX, unique: true })
}

export async function down(db) {
  await db.collection(COLLECTION).dropIndex(INDEX)
}
