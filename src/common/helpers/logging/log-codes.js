import { validateLogCode } from './log-code-validator.js'

export const LogCodes = {
  STATE: {
    STATE_PAYLOAD_SIZE: {
      level: 'info',
      messageFunc: (messageOptions) => `Received payload | size=${messageOptions.payloadSize}`
    },
    STATE_VERSION_UPGRADED: {
      level: 'info',
      messageFunc: ({ sbi, grantCode, fromVersion, toVersion }) =>
        `Upgraded application state grant version | sbi=${sbi} | grantCode=${grantCode} | fromVersion=${fromVersion} | toVersion=${toVersion}`
    },
    STATE_MULTIPLE_APPLICATIONS_FLAG_IGNORED: {
      level: 'warn',
      messageFunc: ({ sbi, grantCode }) =>
        `Grant config sets allowMultipleApplications=false but this SBI already holds several applications; keeping per-application saves | sbi=${sbi} | grantCode=${grantCode}`
    },
    STATE_SAVE_MISSING_APPLICATION_REF: {
      level: 'error',
      messageFunc: ({ sbi, grantCode, grantVersion }) =>
        `Rejected save for a multi-application grant: no applicationRef in state | sbi=${sbi} | grantCode=${grantCode} | grantVersion=${grantVersion}`
    },
    STATE_DELETE_MISSING_APPLICATION_REF: {
      level: 'error',
      messageFunc: ({ sbi, grantCode, grantVersion }) =>
        `Rejected delete: several applications share this version and no applicationRef given | sbi=${sbi} | grantCode=${grantCode} | grantVersion=${grantVersion}`
    },
    STATE_PATCH_MISSING_APPLICATION_REF: {
      level: 'error',
      messageFunc: ({ sbi, grantCode, grantVersion }) =>
        `Rejected patch: several applications share this version and no applicationRef given | sbi=${sbi} | grantCode=${grantCode} | grantVersion=${grantVersion}`
    },
    STATE_PAYLOAD_SIZE_FAILED: {
      level: 'error',
      messageFunc: (messageOptions) =>
        `Large payload approaching limit | size=${messageOptions.payloadSize} | threshold=${messageOptions.threshold} | max=${messageOptions.max} | path=${messageOptions.path}`
    },
    STATE_DELETE_FAILED: {
      level: 'error',
      messageFunc: (messageOptions) =>
        `Failed to delete application state | sbi=${messageOptions.sbi} | grantCode=${messageOptions.grantCode} | errorName=${messageOptions.errorName} | errorMessage=${messageOptions.errorMessage} | errorReason=${messageOptions.errorReason} | errorCode=${messageOptions.errorCode} | isMongoError=${messageOptions.isMongoError} | stack=${messageOptions.stack}`
    },
    STATE_RETRIEVE_FAILED: {
      level: 'error',
      messageFunc: (messageOptions) =>
        `Failed to retrieve application state | sbi=${messageOptions.sbi} | grantCode=${messageOptions.grantCode} | errorName=${messageOptions.errorName} | errorMessage=${messageOptions.errorMessage} | errorReason=${messageOptions.errorReason} | errorCode=${messageOptions.errorCode} | isMongoError=${messageOptions.isMongoError} | stack=${messageOptions.stack}`
    },
    STATE_SAVE_FAILED: {
      level: 'error',
      messageFunc: (messageOptions) =>
        `Failed to save application state | sbi=${messageOptions.sbi} | grantCode=${messageOptions.grantCode} | grantVersion=${messageOptions.grantVersion} | errorName=${messageOptions.errorName} | errorMessage=${messageOptions.errorMessage} | errorReason=${messageOptions.errorReason} | errorCode=${messageOptions.errorCode} | isMongoError=${messageOptions.isMongoError} | stack=${messageOptions.stack}`
    },
    STATE_PATCH_FAILED: {
      level: 'error',
      messageFunc: (messageOptions) =>
        `Failed to patch application state | sbi=${messageOptions.sbi} | grantCode=${messageOptions.grantCode} | errorName=${messageOptions.errorName} | errorMessage=${messageOptions.errorMessage} | errorReason=${messageOptions.errorReason} | errorCode=${messageOptions.errorCode} | isMongoError=${messageOptions.isMongoError} | stack=${messageOptions.stack}`
    },
    STATE_WITH_DEFINITION_FAILED: {
      level: 'error',
      messageFunc: (messageOptions) =>
        `Failed to retrieve state with form definition | sbi=${messageOptions.sbi} | grantCode=${messageOptions.grantCode} | errorName=${messageOptions.errorName} | errorMessage=${messageOptions.errorMessage} | errorReason=${messageOptions.errorReason} | errorCode=${messageOptions.errorCode} | isMongoError=${messageOptions.isMongoError} | stack=${messageOptions.stack}`
    }
  },
  AUTH: {
    TOKEN_VERIFICATION_SUCCESS: {
      level: 'info',
      messageFunc: (messageOptions) => {
        const parts = [
          'Server auth token verified successfully',
          `path=${messageOptions.path}`,
          `method=${messageOptions.method}`
        ]
        if (messageOptions.authMethod) {
          parts.push(`authMethod=${messageOptions.authMethod}`)
        }
        return parts.join(' | ')
      }
    },
    TOKEN_VERIFICATION_FAILURE: {
      level: 'error',
      messageFunc: (messageOptions) =>
        `Server auth token invalid | errorName: ${messageOptions.errorName} | errorMessage: ${messageOptions.errorMessage} | stack: ${messageOptions.stack || 'N/A'}`
    },
    AUTH_DEBUG: {
      level: 'debug',
      messageFunc: (messageOptions) =>
        `Auth debug for path=${messageOptions.path}: isAuthenticated=${messageOptions.isAuthenticated}, strategy=${messageOptions.strategy}, mode=${messageOptions.mode}, hasCredentials=${messageOptions.hasCredentials}, hasToken=${messageOptions.hasToken}, hasProfile=${messageOptions.hasProfile}, userAgent=${messageOptions.userAgent}, referer=${messageOptions.referer}, queryParams=${JSON.stringify(messageOptions.queryParams)}, authError=${messageOptions.authError}`
    },
    SERVICE_JWT_REJECTED: {
      level: 'warn',
      messageFunc: (messageOptions) =>
        `Service-to-service Web Identity token rejected | reason=${messageOptions.reason}`
    }
  },
  SYSTEM: {
    ENV_CONFIG_DEBUG: {
      level: 'debug',
      messageFunc: (messageOptions) =>
        `Environment configuration: ${messageOptions.configType} - ${JSON.stringify(messageOptions.configValues)}`
    },
    SERVER_ERROR: {
      level: 'error',
      messageFunc: (messageOptions) => `Server error occurred: ${messageOptions.error}`
    },
    STARTUP_PHASE: {
      level: 'info',
      messageFunc: (messageOptions) => `Startup phase: ${messageOptions.phase} - ${messageOptions.status}`
    },
    OUTBOUND_TRACING_ALLOWLIST: {
      level: 'info',
      messageFunc: (messageOptions) =>
        `Outbound request tracing: traced=${messageOptions.traced?.join(', ') || 'none'} | notConfigured=${messageOptions.notConfigured?.join(', ') || 'none'}`
    },
    PLUGIN_REGISTRATION: {
      level: 'debug',
      messageFunc: (messageOptions) => `Plugin registration: ${messageOptions.pluginName} - ${messageOptions.status}`
    },
    SYSTEM_STARTUP: {
      level: 'info',
      messageFunc: (messageOptions) => `System startup completed on port=${messageOptions.port}`
    },
    SYSTEM_SHUTDOWN: {
      level: 'info',
      messageFunc: () => `System shutdown initiated`
    }
  },
  APPLICATION_LOCK: {
    ACQUIRED: {
      level: 'debug',
      messageFunc: ({ sbi, ownerId, grantCode, grantVersion }) =>
        `Acquired application lock | sbi=${sbi} | ownerId=${ownerId} | grantCode=${grantCode} | grantVersion=${grantVersion}`
    },
    ACQUISITION_FAILED: {
      level: 'error',
      messageFunc: ({ sbi, ownerId, grantCode, grantVersion, stack }) =>
        `Failed to acquire application lock | sbi=${sbi} | ownerId=${ownerId} | grantCode=${grantCode} | grantVersion=${grantVersion} | stack=${stack}`
    },
    RELEASE_FAILED: {
      level: 'error',
      messageFunc: (messageOptions) =>
        `Failed to release application lock | errorName=${messageOptions.errorName} | errorMessage=${messageOptions.errorMessage} | errorReason=${messageOptions.errorReason} | errorCode=${messageOptions.errorCode} | isMongoError=${messageOptions.isMongoError} | stack=${messageOptions.stack}`
    },
    RELEASED: {
      level: 'info',
      messageFunc: ({ sbi, ownerId, grantCode, grantVersion }) =>
        `Released application lock | sbi=${sbi} | ownerId=${ownerId} | grantCode=${grantCode} | grantVersion=${grantVersion}`
    },
    LOCK_TOKEN_MISSING: {
      level: 'warn',
      messageFunc: ({ path, method }) => `Missing application lock token | path=${path} | method=${method}`
    },
    LOCK_TOKEN_INVALID: {
      level: 'warn',
      messageFunc: ({ path, method, errorName, errorMessage }) =>
        `Invalid application lock token | path=${path} | method=${method} | errorName=${errorName} | errorMessage=${errorMessage}`
    },
    LOCK_TOKEN_WRONG_TYPE: {
      level: 'warn',
      messageFunc: ({ path, method, typ }) =>
        `Invalid application lock token type | path=${path} | method=${method} | typ=${typ}`
    },
    LOCK_TOKEN_MISSING_USER_IDENTITY: {
      level: 'warn',
      messageFunc: ({ path, method, userId }) =>
        `Missing required lock token user identity claim | path=${path} | method=${method} | userId=${userId}`
    },
    LOCK_TOKEN_MISSING_SBI: {
      level: 'warn',
      messageFunc: ({ path, method, sbi }) =>
        `Missing required lock token SBI claim | path=${path} | method=${method} | sbi=${sbi}`
    },
    LOCK_TOKEN_MISSING_GRANT_CODE: {
      level: 'warn',
      messageFunc: ({ path, method, grantCode }) =>
        `Missing required lock token grant code claim | path=${path} | method=${method} | grantCode=${grantCode}`
    },
    LOCK_TOKEN_INVALID_VERSION: {
      level: 'warn',
      messageFunc: ({ path, method, grantVersion }) =>
        `Invalid grantVersion in lock token | path=${path} | method=${method} | grantVersion=${grantVersion}`
    },
    LOCK_CONFLICT: {
      level: 'info',
      messageFunc: ({ path, method, sbi, grantCode, ownerId }) =>
        `Application lock conflict | path=${path} | method=${method} | sbi=${sbi} | grantCode=${grantCode} | ownerId=${ownerId}`
    }
  },
  APPLICATION_LOCKS: {
    RELEASE_FAILED: {
      level: 'error',
      messageFunc: (messageOptions) =>
        `Failed to release application locks | ownerId=${messageOptions.ownerId} | errorName=${messageOptions.errorName} | errorMessage=${messageOptions.errorMessage} | errorReason=${messageOptions.errorReason} | errorCode=${messageOptions.errorCode} | isMongoError=${messageOptions.isMongoError} | stack=${messageOptions.stack}`
    },
    RELEASED: {
      level: 'info',
      messageFunc: ({ ownerId, releasedCount }) => `Released ${releasedCount} application locks for owner ${ownerId}`
    }
  },
  SUBMISSIONS: {
    SUBMISSIONS_PAYLOAD_SIZE: {
      level: 'info',
      messageFunc: (messageOptions) => `Received payload | size=${messageOptions.payloadSize}`
    },
    SUBMISSIONS_PAYLOAD_SIZE_FAILED: {
      level: 'error',
      messageFunc: (messageOptions) =>
        `Large payload approaching limit | size=${messageOptions.payloadSize} | threshold=${messageOptions.threshold} | max=${messageOptions.max} | path=${messageOptions.path}`
    },
    SUBMISSIONS_RETRIEVE_FAILED: {
      level: 'error',
      messageFunc: (messageOptions) =>
        `Failed to retrieve submissions | crn=${messageOptions.crn} | sbi=${messageOptions.sbi} | grantCode=${messageOptions.grantCode} | grantVersion=${messageOptions.grantVersion} | referenceNumber=${messageOptions.referenceNumber} | submittedAt=${messageOptions.submittedAt} | errorName=${messageOptions.errorName} | errorMessage=${messageOptions.errorMessage} | errorReason=${messageOptions.errorReason} | errorCode=${messageOptions.errorCode} | isMongoError=${messageOptions.isMongoError} | stack=${messageOptions.stack}`
    },
    SUBMISSIONS_ADD_FAILED: {
      level: 'error',
      messageFunc: (messageOptions) =>
        `Failed to add submission | crn=${messageOptions.crn} | sbi=${messageOptions.sbi} | grantCode=${messageOptions.grantCode} | grantVersion=${messageOptions.grantVersion} | referenceNumber=${messageOptions.referenceNumber} | previousReferenceNumber=${messageOptions.previousReferenceNumber} | submittedAt=${messageOptions.submittedAt} | errorName=${messageOptions.errorName} | errorMessage=${messageOptions.errorMessage} | errorReason=${messageOptions.errorReason} | errorCode=${messageOptions.errorCode} | isMongoError=${messageOptions.isMongoError} | stack=${messageOptions.stack}`
    }
  },
  TEST_DATA: {
    CLEARED: {
      level: 'info',
      messageFunc: ({ sbi, grantCode, stateDeletedCount, submissionsDeletedCount, locksDeletedCount }) =>
        `Cleared test data | sbi=${sbi} | grantCode=${grantCode} | stateDeletedCount=${stateDeletedCount} | submissionsDeletedCount=${submissionsDeletedCount} | locksDeletedCount=${locksDeletedCount}`
    },
    CLEAR_FAILED: {
      level: 'error',
      messageFunc: (messageOptions) =>
        `Failed to clear test data | sbi=${messageOptions.sbi} | grantCode=${messageOptions.grantCode} | errorName=${messageOptions.errorName} | errorMessage=${messageOptions.errorMessage} | errorReason=${messageOptions.errorReason} | errorCode=${messageOptions.errorCode} | isMongoError=${messageOptions.isMongoError} | stack=${messageOptions.stack}`
    },
    CLEAR_FORBIDDEN: {
      level: 'warn',
      messageFunc: ({ sbi, grantCode, cdpEnvironment }) =>
        `Rejected test-data clear outside permitted environments | sbi=${sbi} | grantCode=${grantCode} | cdpEnvironment=${cdpEnvironment}`
    }
  },
  CONFIG: {
    INGEST_MISSING_PARAMS: {
      level: 'error',
      messageFunc: ({ grantCode, version, bucket }) =>
        `ingestVersion called with missing required params | grantCode=${grantCode} | version=${version} | bucket=${bucket}`
    },
    INGEST_EMPTY_MANIFEST: {
      level: 'warn',
      messageFunc: ({ grantCode, version }) =>
        `No manifest provided for grant version | grantCode=${grantCode} | version=${version}`
    },
    INGEST_MANIFEST_MISSING_ENTRY: {
      level: 'warn',
      messageFunc: ({ grantCode, version }) =>
        `Manifest contains no entry matching grant definition YAML | grantCode=${grantCode} | version=${version}`
    },
    INGEST_UPSERTED: {
      level: 'info',
      messageFunc: ({ grantCode, version, status, grantDefinitionPath }) =>
        `Upserted form definition | grantCode=${grantCode} | version=${version} | status=${status} | path=${grantDefinitionPath}`
    },
    STARTUP_PULL_START: {
      level: 'info',
      messageFunc: () => `Starting broker startup pull`
    },
    STARTUP_PULL_SKIP: {
      level: 'debug',
      messageFunc: ({ grantCode, version, status }) =>
        `Skipping already-ingested grant version | grantCode=${grantCode} | version=${version} | status=${status}`
    },
    STARTUP_PULL_VERSION_FAILED: {
      level: 'error',
      messageFunc: ({ grantCode, version, errorName, errorMessage, stack }) =>
        `Failed to ingest grant version during startup pull | grantCode=${grantCode} | version=${version} | errorName=${errorName} | errorMessage=${errorMessage} | stack=${stack}`
    },
    STARTUP_PULL_COMPLETE: {
      level: 'info',
      messageFunc: ({ total, upserted, failed }) =>
        `Broker startup pull complete | total=${total} | upserted=${upserted} | failed=${failed}`
    }
  },
  SQS: {
    MESSAGE_FAILED: {
      level: 'error',
      messageFunc: ({ consumer, errorName, errorMessage, stack }) =>
        `Failed to process SQS message; leaving for redelivery | consumer=${consumer} | errorName=${errorName} | errorMessage=${errorMessage} | stack=${stack}`
    },
    POLL_FAILED: {
      level: 'error',
      messageFunc: ({ consumer, errorName, errorMessage, stack }) =>
        `SQS poll cycle failed; backing off 5s | consumer=${consumer} | errorName=${errorName} | errorMessage=${errorMessage} | stack=${stack}`
    },
    QUEUE_URL_MISSING: {
      level: 'warn',
      messageFunc: ({ consumer, envVar }) => `${envVar} is not set; SQS consumer will not start | consumer=${consumer}`
    },
    CONSUMER_START: {
      level: 'info',
      messageFunc: ({ consumer, queueUrl }) => `Starting SQS consumer | consumer=${consumer} | queueUrl=${queueUrl}`
    },
    CONSUMER_STOP: {
      level: 'info',
      messageFunc: ({ consumer }) => `Stopping SQS consumer | consumer=${consumer}`
    },
    CONSUMER_SHUTDOWN_ERROR: {
      level: 'error',
      messageFunc: ({ consumer, errorName, errorMessage, stack }) =>
        `SQS consumer shutdown error | consumer=${consumer} | errorName=${errorName} | errorMessage=${errorMessage} | stack=${stack}`
    }
  },
  ALLOWLIST: {
    INGEST_UPSERTED: {
      level: 'info',
      messageFunc: ({ grantCode, version, status, entryCount }) =>
        `Upserted allowlist entries | grantCode=${grantCode} | version=${version} | status=${status} | entryCount=${entryCount}`
    },
    INGEST_FILE_MISSING: {
      level: 'debug',
      messageFunc: ({ grantCode, version }) =>
        `No allowlist.yaml in manifest, preserving existing entries | grantCode=${grantCode} | version=${version}`
    },
    INGEST_EMPTY: {
      level: 'warn',
      messageFunc: ({ grantCode, version }) =>
        `No allowlist entries found for environment, preserving existing entries | grantCode=${grantCode} | version=${version}`
    },
    GRANTS_CHECKED: {
      level: 'debug',
      messageFunc: ({ sbi, matchedCount }) => `Allowlist grants checked | sbi=${sbi} | matchedCount=${matchedCount}`
    },
    GRANTS_UNAUTHORIZED: {
      level: 'warn',
      messageFunc: ({ errorMessage }) => `GET /allowlist/grants, validation failed: ${errorMessage}`
    },
    STARTUP_PULL_FAILED: {
      level: 'error',
      messageFunc: ({ grantCode, errorName, errorMessage, stack }) =>
        `Failed to ingest allowlist during startup pull | grantCode=${grantCode} | errorName=${errorName} | errorMessage=${errorMessage} | stack=${stack}`
    }
  },
  MIGRATIONS: {
    APPLIED: {
      level: 'info',
      messageFunc: ({ db, count, files }) => `Applied migrations | db=${db} | count=${count} | files=${files}`
    },
    NONE_PENDING: {
      level: 'debug',
      messageFunc: ({ db }) => `No pending migrations | db=${db}`
    },
    LOCKED_RETRY: {
      level: 'info',
      messageFunc: ({ db, waitMs }) => `Migrations locked by another instance; retrying | db=${db} | waitMs=${waitMs}`
    },
    VERSION_PARSE_FALLBACK: {
      level: 'warn',
      messageFunc: ({ collection, grantCode, version, defaultVersion }) =>
        `Cannot parse grantVersion; using safe default | collection=${collection} | grantCode=${grantCode} | version=${version} | defaultVersion=${defaultVersion}`
    }
  },
  PURGE: {
    STARTED: {
      level: 'info',
      messageFunc: ({ grantCode, rule }) => `Starting application purge | grantCode=${grantCode} | rule=${rule}`
    },

    COMPLETED: {
      level: 'info',
      messageFunc: ({ grantCode, rule, purgedCount }) =>
        `Completed application purge | grantCode=${grantCode} | rule=${rule} | purgedCount=${purgedCount}`
    },

    FAILED: {
      level: 'error',
      messageFunc: ({ grantCode, rule, errorName, errorMessage, errorReason, errorCode, isMongoError, stack }) =>
        `Application purge failed | grantCode=${grantCode} | rule=${rule} | errorName=${errorName} | errorMessage=${errorMessage} | errorReason=${errorReason} | errorCode=${errorCode} | isMongoError=${isMongoError} | stack=${stack}`
    },

    SKIPPED: {
      level: 'debug',
      messageFunc: ({ reason }) => `Application purge skipped | reason=${reason}`
    }
  },
  REPORTING: {
    DISABLED: {
      level: 'info',
      messageFunc: ({ reason }) => `Reporting is off; no snapshots will be published | reason=${reason}`
    },
    SCHEDULED: {
      level: 'info',
      messageFunc: ({ schedule }) => `Unsubmitted applications snapshot scheduled | schedule=${schedule} | timezone=UTC`
    },
    SCHEDULE_INVALID: {
      level: 'error',
      messageFunc: ({ schedule }) =>
        `Unsubmitted applications snapshot not scheduled; REPORTING_UNSUBMITTED_APPLICATIONS_SCHEDULE is not a valid cron expression | schedule=${schedule}`
    },
    SNAPSHOT_PUBLISHED: {
      level: 'info',
      messageFunc: ({ applicationCount, skippedCount, eventCount, countsByScheme }) =>
        `Published unsubmitted applications snapshot | applicationCount=${applicationCount} | skippedCount=${skippedCount} | eventCount=${eventCount} | countsByScheme=${countsByScheme}`
    },
    DRAFTS_SKIPPED: {
      level: 'warn',
      messageFunc: ({ skippedCount, countsByScheme, countsByReason }) =>
        `Draft applications left out of the unsubmitted applications snapshot; they do not meet the reporting contract | skippedCount=${skippedCount} | countsByScheme=${countsByScheme} | countsByReason=${countsByReason}`
    },
    SNAPSHOT_SKIPPED: {
      level: 'info',
      messageFunc: ({ reason }) => `Unsubmitted applications snapshot skipped | reason=${reason}`
    },
    SNAPSHOT_FAILED: {
      level: 'error',
      messageFunc: ({ errorName, errorMessage }) =>
        `Failed to publish unsubmitted applications snapshot | errorName=${errorName} | errorMessage=${errorMessage}`
    },
    RUN_NOT_RECORDED: {
      level: 'warn',
      messageFunc: ({ errorName, errorMessage }) =>
        `Published unsubmitted applications snapshot but could not record the run; a later run may publish it again | errorName=${errorName} | errorMessage=${errorMessage}`
    },
    LOCK_NOT_RELEASED: {
      level: 'warn',
      messageFunc: ({ errorName, errorMessage }) =>
        `Could not release the unsubmitted applications snapshot lock; it expires on its own | errorName=${errorName} | errorMessage=${errorMessage}`
    }
  }
}

// Validate all log codes once at startup
export const validateLogCodes = (logCodes) => {
  Object.values(logCodes).forEach((entry) => {
    Object.entries(entry).forEach(([key, value]) => {
      if (value === null || value === undefined) {
        throw new Error('logCode must be a non-empty object')
      }

      // Check if this is a leaf node (has level and messageFunc) or a nested node
      if (typeof value === 'object') {
        if ('level' in value || 'messageFunc' in value) {
          // This is a leaf node, check that it has both required properties
          if (!('level' in value && 'messageFunc' in value)) {
            throw new Error(`Invalid log code definition for "${key}": Missing "level" or "messageFunc"`)
          }

          try {
            validateLogCode(value)
          } catch (e) {
            throw new Error(`Invalid log code definition for "${key}": ${e.message}`)
          }
        } else {
          // This is a nested node, recursively validate it
          validateLogCodes({ [key]: value })
        }
      } else {
        throw new TypeError(`Invalid log code definition for "${key}": unexpected value type`)
      }
    })
  })
}

// Validate log codes at startup
try {
  validateLogCodes(LogCodes)
} catch (error) {
  throw new Error(`Log code validation failed: ${error.message}`)
}
