export default {
  rootDir: '.',
  verbose: true,
  resetModules: true,
  clearMocks: true,
  silent: false,
  preset: '@shelf/jest-mongodb',
  watchPathIgnorePatterns: ['globalConfig'],
  testMatch: ['**/src/**/*.test.js', '**/scripts/**/*.test.js'],
  testPathIgnorePatterns: ['<rootDir>/integration/'],
  reporters: ['default', ['github-actions', { silent: false }], 'summary'],
  setupFiles: ['<rootDir>/.jest/setup-files.js'],
  setupFilesAfterEnv: ['<rootDir>/.jest/setup-files-after-env.js'],
  collectCoverageFrom: ['src/**/*.js'],
  coveragePathIgnorePatterns: ['<rootDir>/node_modules/', '<rootDir>/.server', 'index.js'],
  coverageDirectory: '<rootDir>/coverage',
  transform: {
    '^.+\\.js$': 'babel-jest'
  },
  transformIgnorePatterns: [
    `node_modules/(?!${[
      '@defra/hapi-tracing/', // Supports ESM only
      '@defra/grants-reporting-publisher/', // Supports ESM only
      'node-fetch/', // Supports ESM only
      String.raw`mongodb/lib/runtime_adapters\.js$` // Uses dynamic import('os'), unsupported in Jest's VM without ESM mode
    ].join('|')})`
  ]
}
