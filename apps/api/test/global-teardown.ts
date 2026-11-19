import { PrismaClient } from '@prisma/client';

/** global-setup이 만든 테스트 스키마만 지움 */
export default async function () {
  const schema = process.env.MOVIA_E2E_SCHEMA;
  const url = process.env.MOVIA_E2E_DB_URL;
  if (!schema?.startsWith('e2e_') || !url) return;
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await prisma.$disconnect();
}
