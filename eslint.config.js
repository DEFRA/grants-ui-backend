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
      'sonarjs/max-lines-per-function': ['error', { maximum: 75 }],
      'sonarjs/no-duplicate-string': 'error',
      'sonarjs/no-undefined-assignment': 'warn',
      'sonarjs/too-many-break-or-continue-in-loop': 'error',
      // S109 has no SonarJS ESLint equivalent. Warn while existing literals are still in use.
      'no-magic-numbers': ['warn', { ignore: [-1, 0, 1], ignoreArrayIndexes: true }],
      // S7773 has no SonarJS ESLint equivalent.
      'no-restricted-globals': [
        'error',
        {
          checkGlobalObject: true,
          globals: [
            { name: 'parseInt', message: 'Use Number.parseInt instead.' },
            { name: 'parseFloat', message: 'Use Number.parseFloat instead.' },
            { name: 'isFinite', message: 'Use Number.isFinite instead and convert the input explicitly if needed.' },
            { name: 'isNaN', message: 'Use Number.isNaN instead and convert the input explicitly if needed.' },
            { name: 'Infinity', message: 'Use Number.POSITIVE_INFINITY or Number.NEGATIVE_INFINITY instead.' },
            { name: 'NaN', message: 'Use Number.NaN instead.' }
          ]
        }
      ],
      'no-shadow': ['error', { hoist: 'all' }],
      'prefer-object-spread': 'error'
    }
  }
]
