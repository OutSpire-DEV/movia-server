import { execSync } from 'child_process';

/**
 * 테스트마다 새 스키마(e2e_<시각>)를 만들어 마이그레이션(migrate deploy, 기존 데이터는 건드리지 않음).
 * 끝나면 global-teardown이 그 스키마만 지움.
 */
export default async function () {
  const base = process.env.TEST_DATABASE_URL ?? 'postgresql://postgres:movia@localhost:55432/movia_test';
  const schema = `e2e_${Date.now()}`;
  const url = `${base.split('?')[0]}?schema=${schema}`;
  process.env.MOVIA_E2E_DB_URL = url;
  process.env.MOVIA_E2E_SCHEMA = schema;
  execSync('npx prisma migrate deploy', { stdio: 'inherit', env: { ...process.env, DATABASE_URL: url } });
}
