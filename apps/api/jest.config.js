/**
 * 테스트 두 묶음
 * - unit: src 안의 *.spec.ts (DB 없이, 가짜 Prisma)
 * - e2e: test/*.e2e-spec.ts (실제 Postgres, 테스트마다 새 스키마)
 * `npm test`는 둘 다 + 커버리지(기준 미달이면 실패)
 */
const base = { moduleFileExtensions: ['js', 'json', 'ts'], testEnvironment: 'node', transform: { '^.+\\.(t|j)s$': 'ts-jest' } };
module.exports = {
  projects: [
    { ...base, displayName: 'unit', rootDir: '.', testMatch: ['<rootDir>/src/**/*.spec.ts'] },
    {
      ...base,
      displayName: 'e2e',
      rootDir: '.',
      testMatch: ['<rootDir>/test/**/*.e2e-spec.ts'],
      globalSetup: '<rootDir>/test/global-setup.ts',
      globalTeardown: '<rootDir>/test/global-teardown.ts',
      testTimeout: 60000,
    },
  ],
  collectCoverageFrom: ['src/**/*.ts', '!src/main.ts', '!src/**/*.spec.ts'],
  coverageDirectory: 'coverage',
  coverageReporters: ['text-summary', 'text', 'lcov', 'json-summary'],
  coverageThreshold: {
    global: { lines: 80, statements: 80, functions: 70, branches: 60 },
  },
};
