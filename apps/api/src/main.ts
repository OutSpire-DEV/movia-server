import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { setupApp } from './setup';

// BigInt(업로드 size) JSON 직렬화
(BigInt.prototype as any).toJSON = function () {
  return Number(this);
};

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.getHttpAdapter().getInstance().set('trust proxy', 1); // Render 프록시 뒤 실제 IP
  app.enableShutdownHooks();
  setupApp(app);
  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port, '0.0.0.0');
  // 로드밸런서(Render) 유휴 연결 시간보다 길게: 재사용 중인 연결이 먼저 끊겨 502가 나는 것을 막음
  const server = app.getHttpServer();
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  Logger.log(`MOVIA API http://localhost:${port}  ·  Swagger http://localhost:${port}/api/docs`, 'Bootstrap');
}
bootstrap();
