export default {
  mongodbMemoryServerOptions: {
    binary: {
      checkMD5: false
    },
    instance: {
      dbName: 'grants-ui-backend'
    },
    replSet: {
      count: 1,
      storageEngine: 'wiredTiger'
    }
  },
  mongoURLEnvName: 'MONGO_URI'
}
