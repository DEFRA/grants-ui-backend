import neostandard from 'neostandard'
import sonarjs from 'eslint-plugin-sonarjs'

export default [
  { ignores: neostandard.resolveIgnoresFromGitignore() },
  ...neostandard({
    env: ['node', 'jest'],
    noJsx: true,
    noStyle: true
  }),
  {
    files: ['src/**/*.js'],
    ignores: ['**/*.test.js', '**/__mocks__/**'],
    plugins: { sonarjs },
    rules: {
      'sonarjs/cyclomatic-complexity': ['error', { threshold: 10 }],
      'sonarjs/cognitive-complexity': ['error', 15],
      'sonarjs/nested-control-flow': ['error', { maximumNestingLevel: 3 }],
      'sonarjs/max-lines': ['error', { maximum: 500 }],
      'sonarjs/no-undefined-assignment': 'warn',
      'sonarjs/too-many-break-or-continue-in-loop': 'error',
      'no-shadow': ['error', { hoist: 'all' }],
      'prefer-object-spread': 'error'
    }
  }
]
