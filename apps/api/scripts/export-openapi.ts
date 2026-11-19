/** Swagger(OpenAPI) 문서를 openapi.json 파일로 저장 → 프론트에서 타입 생성(npx openapi-typescript apps/api/openapi.json -o src/api/types.ts) */
import { NestFactory } from '@nestjs/core';
import { writeFileSync } from 'fs';
import { join } from 'path';
import { AppModule } from '../src/app.module';
import { setupApp } from '../src/setup';

async function main() {
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  const doc = setupApp(app);
  writeFileSync(join(__dirname, '..', 'openapi.json'), JSON.stringify(doc, null, 2));
  await app.close();
  console.log('openapi.json written:', Object.keys(doc.paths).length, 'paths');
}
main();
