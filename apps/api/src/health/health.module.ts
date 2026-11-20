import { Controller, Get, Module, ServiceUnavailableException } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../common/decorators';
import { PrismaService, ShutdownState } from '../common/prisma.service';

@ApiTags('health')
@Controller('health')
@Public()
@SkipThrottle()
export class HealthController {
  constructor(private prisma: PrismaService, private shutdown: ShutdownState) {}

  @Get()
  @ApiOperation({ summary: '헬스체크(Render healthCheckPath)', description: 'DB까지 확인' })
  async health() {
    if (this.shutdown.draining) throw new ServiceUnavailableException('종료 중');
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      throw new ServiceUnavailableException('DB 연결 실패');
    }
    return { status: 'ok', db: 'ok', version: process.env.RENDER_GIT_COMMIT?.slice(0, 7) ?? 'local', time: new Date().toISOString() };
  }
}

@Module({ controllers: [HealthController] })
export class HealthModule {}
