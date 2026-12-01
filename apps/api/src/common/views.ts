import { Prisma } from '@prisma/client';
import { mediaUrl } from './media';

/** 피드·목록에 쓰는 게시물 include */
export const postInclude = (meId?: string) =>
  ({
    user: { select: { id: true, nickname: true, avatarUrl: true } },
    frame: { select: { id: true, title: true, creator: { select: { id: true, userId: true, handle: true, displayName: true, avatarUrl: true } } } },
    ...(meId
      ? { likes: { where: { userId: meId }, select: { userId: true } }, saves: { where: { userId: meId }, select: { userId: true } } }
      : {}),
  }) satisfies Prisma.PostInclude;

export function toPost(p: any) {
  return {
    id: p.id,
    title: p.title,
    caption: p.caption,
    videoUrl: mediaUrl(p.videoKey),
    thumbnailUrl: mediaUrl(p.thumbnailKey),
    durationMs: p.durationMs,
    visibility: p.visibility,
    likeCount: p.likeCount,
    commentCount: p.commentCount,
    saveCount: p.saveCount,
    viewCount: p.viewCount,
    version: p.version,
    createdAt: p.createdAt,
    user: p.user ? { ...p.user, avatarUrl: mediaUrl(p.user.avatarUrl) } : undefined,
    frame: p.frame
      ? { id: p.frame.id, title: p.frame.title, creator: p.frame.creator && { ...p.frame.creator, avatarUrl: mediaUrl(p.frame.creator.avatarUrl) } }
      : undefined,
    /** Creator's Pick: 이 프레임의 크리에이터가 골라 준 시각(없으면 null) */
    pickedAt: p.pickedAt ?? null,
    likedByMe: Array.isArray(p.likes) ? p.likes.length > 0 : false,
    savedByMe: Array.isArray(p.saves) ? p.saves.length > 0 : false,
  };
}

export function toFrame(f: any) {
  return {
    id: f.id,
    title: f.title,
    description: f.description,
    status: f.status,
    alphaVideoUrl: mediaUrl(f.alphaVideoKey),
    thumbnailUrl: mediaUrl(f.thumbnailKey),
    durationMs: f.durationMs,
    difficulty: f.difficulty ?? null,
    bpm: f.bpm ?? null,
    layout: f.layout,
    tags: f.tags,
    useCount: f.useCount,
    version: f.version,
    publishedAt: f.publishedAt,
    createdAt: f.createdAt,
    creator: f.creator ? { id: f.creator.id, userId: f.creator.userId, handle: f.creator.handle, displayName: f.creator.displayName, avatarUrl: mediaUrl(f.creator.avatarUrl) } : undefined,
    song: f.song ?? null,
  };
}

/** 공개 범위 확인: 공개 / 팔로워 / 비공개 */
export function visibleWhere(meId?: string, followingIds: string[] = []): Prisma.PostWhereInput {
  const or: Prisma.PostWhereInput[] = [{ visibility: 'PUBLIC' }];
  if (meId) {
    or.push({ userId: meId });
    if (followingIds.length) or.push({ visibility: 'FOLLOWERS', userId: { in: followingIds } });
  }
  return { deletedAt: null, OR: or };
}
