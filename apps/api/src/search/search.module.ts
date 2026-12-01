import { Controller, Get, Injectable, Module, Query } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, Length } from 'class-validator';
import { AuthUser, CurrentUser, Public } from '../common/decorators';
import { mediaUrl } from '../common/media';
import { PrismaService } from '../common/prisma.service';
import { postInclude, toFrame, toPost } from '../common/views';

export class SearchQuery {
  @ApiProperty({ description: '검색어(2자 이상)' }) @IsString() @Length(1, 50) q!: string;
  @ApiPropertyOptional({ enum: ['all', 'creators', 'frames', 'posts'], default: 'all' })
  @IsOptional() @IsIn(['all', 'creators', 'frames', 'posts']) type?: 'all' | 'creators' | 'frames' | 'posts' = 'all';
}

@Injectable()
export class SearchService {
  constructor(private prisma: PrismaService) {}
  async search(q: string, type: string, meId?: string) {
    const term = q.trim();
    const ci = { contains: term, mode: 'insensitive' as const };
    const take = type === 'all' ? 5 : 30;
    const [creators, frames, posts] = await Promise.all([
      type === 'all' || type === 'creators'
        ? this.prisma.creator.findMany({ where: { status: 'APPROVED', OR: [{ handle: ci }, { displayName: ci }] }, take })
        : [],
      type === 'all' || type === 'frames'
        ? this.prisma.frame.findMany({ where: { status: 'PUBLISHED', OR: [{ title: ci }, { tags: { has: term } }, { creator: { displayName: ci } }] }, include: { creator: true, song: true }, take })
        : [],
      type === 'all' || type === 'posts'
        ? this.prisma.post.findMany({ where: { deletedAt: null, visibility: 'PUBLIC', OR: [{ title: ci }, { caption: ci }] }, orderBy: { createdAt: 'desc' }, include: postInclude(meId), take })
        : [],
    ]);
    return {
      creators: creators.map((c) => ({ id: c.id, userId: c.userId, handle: c.handle, displayName: c.displayName, avatarUrl: mediaUrl(c.avatarUrl) })),
      frames: frames.map(toFrame),
      posts: posts.map(toPost),
    };
  }
}

@ApiTags('search')
@Controller('search')
export class SearchController {
  constructor(private svc: SearchService) {}

  @Public()
  @Get()
  @ApiOperation({ summary: '검색(크리에이터·프레임·영상)', description: '가운데 촬영 버튼의 프레임 찾기에도 type=frames로 사용' })
  search(@Query() q: SearchQuery, @CurrentUser() u?: AuthUser) {
    return this.svc.search(q.q, q.type ?? 'all', u?.id);
  }
}

@Module({ controllers: [SearchController], providers: [SearchService] })
export class SearchModule {}
