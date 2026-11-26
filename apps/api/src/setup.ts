import { INestApplication, RequestMethod, ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { ErrorFilter, EnvelopeInterceptor } from './common/http';

/** main.ts와 테스트가 같이 쓰는 앱 설정 */
export function setupApp(app: INestApplication) {
  app.setGlobalPrefix('api/v1', {
    exclude: [
      { path: 'health', method: RequestMethod.GET }, { path: 'health/deep', method: RequestMethod.GET },
      // 소개·대기자 페이지(moviaapp.xyz 첫 화면)
      { path: '', method: RequestMethod.GET }, { path: 'join', method: RequestMethod.GET },
      { path: 'join/demo.mp4', method: RequestMethod.GET }, { path: 'join/poster.jpg', method: RequestMethod.GET },
    ],
  });
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  const origins = (process.env.CORS_ORIGINS ?? 'http://localhost:5173,http://localhost:3000').split(',').map((s) => s.trim()).filter(Boolean);
  app.enableCors({ origin: origins, credentials: true, exposedHeaders: ['ETag'] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.useGlobalInterceptors(new EnvelopeInterceptor());
  app.useGlobalFilters(new ErrorFilter());

  const config = new DocumentBuilder()
    .setTitle('MOVIA API')
    .setDescription(
      '크리에이터 누끼 영상(프레임)을 카메라 화면에 겹쳐 같이 춤추고 올리는 서비스의 REST API.\n\n' +
        '- 성공 응답: `{ data, meta? }` (목록은 meta.nextCursor로 다음 쪽)\n' +
        '- 오류 응답: `{ error: { code, message } }`\n' +
        '- 로그인: POST /api/v1/auth/google (또는 데모용 /auth/guest) → accessToken을 오른쪽 위 Authorize에 넣기\n' +
        '- 업로드: /uploads/presign → PUT → /uploads/:id/complete, 실패하거나 100MB 초과면 /uploads/multipart',
    )
    .setVersion('0.1.0')
    .addBearerAuth()
    .build();
  const doc = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api/docs', app, doc, { jsonDocumentUrl: 'api/docs-json', swaggerOptions: { persistAuthorization: true } });
  return doc;
}
