import { hash } from 'node:crypto'
import Boom from '@hapi/boom'

const DUPLICATE_KEY_ERROR = 11000
const STAGE_REFERENCE_ALPHABET = 'ABCDEFHJKLMNPRSTUVWXYZ23456789'
const STAGE_REFERENCE_BASE = STAGE_REFERENCE_ALPHABET.length
const STAGE_REFERENCE_SUFFIX_LENGTH = 3
const STAGE_REFERENCE_SEPARATOR = '-'
const STAGE_REFERENCE_COUNT = STAGE_REFERENCE_BASE ** STAGE_REFERENCE_SUFFIX_LENGTH
// A step of 1,009 visits all 27,000 suffixes once before repeating.
const STAGE_REFERENCE_STEP = 1009

function currentStageFilter({ sbi, grantCode, stageRef }) {
  const suffixLengthWithSeparator = STAGE_REFERENCE_SUFFIX_LENGTH + STAGE_REFERENCE_SEPARATOR.length
  return { originalApplicationRef: stageRef.slice(0, -suffixLengthWithSeparator), sbi, grantCode, stageRef }
}

function formatStageReference(originalApplicationRef, sequence) {
  const offset = hash('sha256', originalApplicationRef, 'buffer').readUInt32BE()
  const index = (offset + sequence * STAGE_REFERENCE_STEP) % STAGE_REFERENCE_COUNT
  const digits = index.toString(STAGE_REFERENCE_BASE).padStart(STAGE_REFERENCE_SUFFIX_LENGTH, '0')
  const suffix = Array.from(
    digits,
    (digit) => STAGE_REFERENCE_ALPHABET[Number.parseInt(digit, STAGE_REFERENCE_BASE)]
  ).join('')
  return `${originalApplicationRef}${STAGE_REFERENCE_SEPARATOR}${suffix}`
}

/**
 * Stages share one counter on their original application. Increment before
 * issuing a reference so concurrent requests can skip values but never reuse them.
 */
async function allocateStageReference(applications, { _id, sbi, grantCode, applicationRef }, session) {
  const filter = {
    _id,
    sbi,
    grantCode,
    applicationRef,
    'state.applicationStatus': { $ne: 'PURGED' },
    $or: [{ stageReferenceSequence: { $exists: false } }, { stageReferenceSequence: { $lt: STAGE_REFERENCE_COUNT } }]
  }
  let stageRef

  do {
    const application = await applications.findOneAndUpdate(
      filter,
      { $inc: { stageReferenceSequence: 1 } },
      { returnDocument: 'after', projection: { stageReferenceSequence: 1 }, session }
    )
    if (!application) {
      throw Boom.conflict('No stage references are available for this application')
    }
    stageRef = formatStageReference(applicationRef, application.stageReferenceSequence)
  } while (
    await applications.findOne({ sbi, grantCode, applicationRef: stageRef }, { projection: { _id: 1 }, session })
  )

  return stageRef
}

export function createApplicationStageRepository({ getStateCollection, getStagesCollection, withTransaction }) {
  function getApplicationStage(scope) {
    return getStagesCollection().findOne(currentStageFilter(scope))
  }

  function getStageForApplication({ sbi, grantCode, originalApplicationRef, stageCode }) {
    return getStagesCollection().findOne({ sbi, grantCode, originalApplicationRef, stageCode })
  }

  async function createApplicationStage(parent, stageCode, pinnedMajor) {
    const { sbi, grantCode, applicationRef: originalApplicationRef } = parent
    const collection = getStagesCollection()
    const filter = { sbi, grantCode, originalApplicationRef, stageCode }
    const now = new Date()

    try {
      // Allocate and insert together so a hard delete cannot leave a stage created in flight.
      return await withTransaction(async (session) => {
        const stageRef = await allocateStageReference(getStateCollection(), parent, session)
        return collection.findOneAndUpdate(
          filter,
          {
            $setOnInsert: {
              stageRef,
              pinnedMajor,
              state: { $$__referenceNumber: stageRef },
              createdAt: now,
              updatedAt: now
            }
          },
          { upsert: true, returnDocument: 'after', session }
        )
      })
    } catch (error) {
      if (error.code === DUPLICATE_KEY_ERROR) {
        const existing = await collection.findOne(filter)
        if (existing) {
          return existing
        }
      }
      throw error
    }
  }

  function saveApplicationStage({ sbi, grantCode, stageRef, state }) {
    return getStagesCollection().updateOne(currentStageFilter({ sbi, grantCode, stageRef }), {
      $set: { state: { ...state, $$__referenceNumber: stageRef } },
      $currentDate: { updatedAt: true }
    })
  }

  /**
   * Compare against the stage reference being cleared so concurrent requests
   * can only reset it once. Earlier references cannot save into the new stage.
   */
  async function resetApplicationStage(stage, parent) {
    const stageRef = await allocateStageReference(getStateCollection(), parent)
    const result = await getStagesCollection().updateOne(
      { _id: stage._id, stageRef: stage.stageRef },
      {
        $set: { stageRef, state: { $$__referenceNumber: stageRef } },
        $currentDate: { updatedAt: true }
      }
    )
    return result.matchedCount ? stageRef : null
  }

  async function deleteApplicationStagesForGrant({ sbi, grantCode }) {
    return getStagesCollection().deleteMany({ sbi, grantCode })
  }

  return {
    getApplicationStage,
    getStageForApplication,
    createApplicationStage,
    saveApplicationStage,
    resetApplicationStage,
    deleteApplicationStagesForGrant
  }
}
