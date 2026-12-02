import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { IdempotencyInterceptor } from './common/idempotency';
import { UserThrottlerGuard } from './common/user-throttler.guard';
import { AuthGuard } from './auth/auth.guard';
import { AuthModule } from './auth/auth.module';
import { PrismaModule } from './common/prisma.service';
import { CreatorsModule } from './creators/creators.module';
import { FeedsModule } from './feeds/feeds.module';
import { FramesModule } from './frames/frames.module';
import { HealthModule } from './health/health.module';
import { JobsModule } from './jobs/jobs.module';
import { NotificationsModule } from './notifications/notifications.module';
import { PostsModule } from './posts/posts.module';
import { SearchModule } from './search/search.module';
import { SongsModule } from './songs/songs.module';
import { StorageModule } from './storage/storage.service';
import { UploadsModule } from './uploads/uploads.module';
import { UsersModule } from './users/users.module';
import { EditsModule } from './edits/edits.module';
import { CompositesModule } from './composites/composites.module';
import { WaitlistModule } from './waitlist/waitlist.module';
import { FeedbackModule } from './feedback/feedback.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: Number(process.env.RATE_LIMIT_PER_MIN ?? 120) }]),
    PrismaModule, StorageModule, NotificationsModule,
    AuthModule, UsersModule, CreatorsModule, FramesModule, SongsModule, PostsModule,
    FeedsModule, SearchModule, UploadsModule, JobsModule, HealthModule, EditsModule, CompositesModule, WaitlistModule, FeedbackModule,
  ],
  providers: [
    // 순서 중요: 먼저 로그인 확인(req.user) → 사용자 단위 요청 수 제한
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: UserThrottlerGuard },
    { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
  ],
})
export class AppModule {}
