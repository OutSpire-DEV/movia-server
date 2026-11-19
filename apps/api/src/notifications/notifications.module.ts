import { Controller, Get, Global, HttpCode, Injectable, Module, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { NotificationType } from '@prisma/client';
import { AuthUser, CurrentUser } from '../common/decorators';
import { CursorQuery, cursorArgs, page } from '../common/pagination';
import { PrismaService } from '../common/prisma.service';
import { mediaUrl } from '../common/media';

@Injectable()
export class NotificationsService {
  constructor(private prisma: PrismaService) {}

  /** 자기 자신에게는 알림을 만들지 않음 */
  async notify(recipientId: string, actorId: string | null, type: NotificationType, ref: { postId?: string; commentId?: string; frameId?: string } = {}) {
    if (actorId && recipientId === actorId) return;
    await this.prisma.notification.create({ data: { recipientId, actorId, type, ...ref } });
  }

  async list(userId: string, q: CursorQuery) {
    const { limit, ...args } = cursorArgs(q);
    const rows = await this.prisma.notification.findMany({
      where: { recipientId: userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      include: { actor: { select: { id: true, nickname: true, avatarUrl: true } } },
      ...args,
    });
    const r = page(rows, limit);
    return { ...r, data: r.data.map((n) => ({ ...n, actor: n.actor && { ...n.actor, avatarUrl: mediaUrl(n.actor.avatarUrl) } })) };
  }

  unread(userId: string) {
    return this.prisma.notification.count({ where: { recipientId: userId, readAt: null } }).then((count) => ({ count }));
  }

  readAll(userId: string) {
    return this.prisma.notification.updateMany({ where: { recipientId: userId, readAt: null }, data: { readAt: new Date() } }).then((r) => ({ updated: r.count }));
  }
}

@ApiTags('notifications')
@ApiBearerAuth()
@Controller('notifications')
export class NotificationsController {
  constructor(private svc: NotificationsService) {}

  @Get()
  @ApiOperation({ summary: '알림 목록(홈 탭 알림)', description: 'LIKE·COMMENT·FOLLOW·FRAME_READY' })
  list(@CurrentUser() u: AuthUser, @Query() q: CursorQuery) {
    return this.svc.list(u.id, q);
  }

  @Get('unread-count')
  @ApiOperation({ summary: '안 읽은 알림 수(종 아이콘 빨간 점)' })
  unread(@CurrentUser() u: AuthUser) {
    return this.svc.unread(u.id);
  }

  @Post('read-all')
  @HttpCode(200)
  @ApiOperation({ summary: '모두 읽음' })
  readAll(@CurrentUser() u: AuthUser) {
    return this.svc.readAll(u.id);
  }
}

@Global()
@Module({ controllers: [NotificationsController], providers: [NotificationsService], exports: [NotificationsService] })
export class NotificationsModule {}
