import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

export class CursorQuery {
  @ApiPropertyOptional({ description: '이전 응답의 meta.nextCursor' })
  @IsOptional()
  @IsString()
  cursor?: string;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number = 20;
}

/** take+1개를 받아 다음 커서를 계산 */
export function page<T extends { id: string }>(rows: T[], limit: number) {
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  return { data: items, meta: { nextCursor: hasMore ? items[items.length - 1].id : null } };
}

export function cursorArgs(q: CursorQuery) {
  const limit = q.limit ?? 20;
  return {
    take: limit + 1,
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    limit,
  };
}

/** 오프셋 커서(hot 보드처럼 점수 정렬일 때) */
export function offsetFrom(cursor?: string) {
  const n = cursor ? parseInt(Buffer.from(cursor, 'base64url').toString(), 10) : 0;
  return Number.isFinite(n) && n > 0 ? n : 0;
}
export function offsetCursor(n: number) {
  return Buffer.from(String(n)).toString('base64url');
}
