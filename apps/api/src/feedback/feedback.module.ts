import { Body, Controller, Get, HttpCode, Injectable, Module, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { IsIn } from 'class-validator';
import { AuthUser, CurrentUser, Public } from '../common/decorators';
import { perMin } from '../common/limits';
import { PrismaService } from '../common/prisma.service';
import { PRICE, USE } from '../waitlist/waitlist.module';

export class FeedbackDto {
  @ApiProperty({ enum: USE, description: '크리에이터와 이렇게 춤출 것 같은 빈도' }) @IsIn(USE as unknown as string[]) wouldUse!: string;
  @ApiProperty({ enum: PRICE, description: '크리에이터 독점 프레임에 낼 수 있는 금액(월)' }) @IsIn(PRICE as unknown as string[]) priceAnswer!: string;
}

/** 공개 통계에서 뺄 계정(데모·시험 계정). 쉼표로 구분한 사용자 id */
const excluded = () => (process.env.STATS_EXCLUDE_USER_IDS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const share = (n: number, d: number) => (d ? Math.round((n / d) * 1000) / 1000 : null);
const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

@Injectable()
export class FeedbackService {
  constructor(private prisma: PrismaService) {}

  async save(userId: string, dto: FeedbackDto) {
    const data = { wouldUse: dto.wouldUse.toUpperCase() as any, priceAnswer: dto.priceAnswer.toUpperCase() as any };
    await this.prisma.feedback.upsert({ where: { userId }, create: { userId, ...data }, update: data });
    return { saved: true };
  }

  /** 실제 사용 증거: 사람 수·합성 성공률·처리 시간·설문 분포. 개인 정보 없이 집계만 */
  async publicStats() {
    const ex = excluded();
    const notDemo = ex.length ? { userId: { notIn: ex } } : {};
    const since = new Date(Date.now() - 7 * 86400_000);
    const [users, users7d, posts, jobs, fb] = await Promise.all([
      this.prisma.user.count({ where: ex.length ? { id: { notIn: ex } } : {} }),
      this.prisma.user.count({ where: { createdAt: { gte: since }, ...(ex.length ? { id: { notIn: ex } } : {}) } }),
      this.prisma.post.count({ where: { deletedAt: null, ...notDemo } }),
      this.prisma.compositeJob.findMany({ where: { status: { in: ['DONE', 'FAILED'] }, ...notDemo }, select: { status: true, startedAt: true, finishedAt: true } }),
      this.prisma.feedback.findMany({ where: notDemo, select: { wouldUse: true, priceAnswer: true } }),
    ]);
    const done = jobs.filter((j) => j.status === 'DONE');
    const secs = done.filter((j) => j.startedAt && j.finishedAt).map((j) => Math.round((j.finishedAt!.getTime() - j.startedAt!.getTime()) / 1000));
    const count = (key: 'wouldUse' | 'priceAnswer') => fb.reduce<Record<string, number>>((a, r) => ((a[r[key].toLowerCase()] = (a[r[key].toLowerCase()] ?? 0) + 1), a), {});
    const paying = fb.filter((r) => r.priceAnswer !== 'FREE_ONLY').length;
    const repeat = fb.filter((r) => r.wouldUse === 'WEEKLY' || r.wouldUse === 'MONTHLY').length;
    return {
      users, usersLast7d: users7d, posts,
      composites: { finished: jobs.length, succeeded: done.length, successRate: share(done.length, jobs.length), medianSeconds: median(secs) },
      survey: { answers: fb.length, wouldUse: count('wouldUse'), price: count('priceAnswer'), repeatShare: share(repeat, fb.length), willingToPayShare: share(paying, fb.length) },
      excludesDemoAccounts: ex.length,
      generatedAt: new Date().toISOString(),
    };
  }
}

@ApiTags('feedback')
@Controller()
export class FeedbackController {
  constructor(private svc: FeedbackService) {}

  @Post('feedback') @HttpCode(200) @ApiBearerAuth() @Throttle(perMin(10))
  @ApiOperation({ summary: '앱 안 설문 저장(게시 후 한 번)', description: '사용자당 1줄. 다시 내면 답만 갱신' })
  save(@CurrentUser() u: AuthUser, @Body() dto: FeedbackDto) { return this.svc.save(u.id, dto); }

  @Get('stats/public') @Public() @SkipThrottle()
  @ApiOperation({ summary: '공개 사용 통계(심사·투명성용)', description: '가입자·게시물·합성 성공률·중간 처리 시간·설문 분포. 데모 계정(STATS_EXCLUDE_USER_IDS)은 뺌. 개인 정보 없음' })
  stats() { return this.svc.publicStats(); }
}

@Module({ controllers: [FeedbackController], providers: [FeedbackService] })
export class FeedbackModule {}
