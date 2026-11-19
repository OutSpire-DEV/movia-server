/**
 * 데모 데이터(가짜). 실제 개인정보 없음. 여러 번 실행해도 같은 결과(시드 사용자는 providerId 'seed-'로 지우고 다시 만듦).
 * 영상·이미지 key는 자리표시자 → PUBLIC_MEDIA_BASE_URL 아래에 같은 경로로 올리면 화면에 보임.
 */
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const h = (hours: number) => new Date(Date.now() - hours * 3600_000);

async function main() {
  await prisma.user.deleteMany({ where: { providerId: { startsWith: 'seed-' } } });
  await prisma.song.deleteMany({ where: { sourceUrl: { startsWith: 'seed:' } } });

  const songs = await Promise.all([
    prisma.song.create({ data: { title: 'Cypher Beat 01', artist: 'MOVIA Demo', licenseType: 'OWNED', allowInVideo: true, bpm: 96, sourceUrl: 'seed:1', audioKey: 'demo/songs/cypher-01.mp3' } }),
    prisma.song.create({ data: { title: 'Free Groove', artist: 'CC0 Artist (demo)', licenseType: 'CC0', allowInVideo: true, bpm: 110, sourceUrl: 'seed:2', audioKey: 'demo/songs/free-groove.mp3' } }),
    prisma.song.create({ data: { title: '내 음악으로 추기', artist: '-', licenseType: 'BYO', allowInVideo: false, sourceUrl: 'seed:3' } }),
  ]);

  const mkCreator = (key: string, nickname: string, handle: string, displayName: string, bio: string) =>
    prisma.user.create({
      data: {
        provider: 'GUEST', providerId: `seed-${key}`, nickname, role: 'CREATOR', country: key === 'tushar' ? 'IN' : 'KR',
        avatarUrl: `demo/avatars/${handle}.jpg`,
        creator: { create: { handle, displayName, bio, status: 'APPROVED', avatarUrl: `demo/avatars/${handle}.jpg` } },
      },
      include: { creator: true },
    });

  const tushar = await mkCreator('tushar', 'Tushar Shetty', 'tusharshetty', 'Tushar Shetty', 'Hip-hop dancer from India · 첫 번째 MOVIA 크리에이터(데모 데이터)');
  const pop = await mkCreator('pop', 'Popping Demo', 'demo_popping', 'Popping Demo', '팝핀 데모 크리에이터');
  const kpop = await mkCreator('kpop', 'K-Choreo Demo', 'demo_kchoreo', 'K-Choreo Demo', 'K-pop 안무 데모 크리에이터');

  const frame = (creatorId: string, title: string, slug: string, songId: string, tags: string[], hoursAgo: number, layout: object) =>
    prisma.frame.create({
      data: {
        creatorId, title, status: 'PUBLISHED', tags, songId, durationMs: 30000, layout,
        sourceKey: `demo/frames/${slug}/source.mp4`, alphaVideoKey: `demo/frames/${slug}/alpha.mp4`, thumbnailKey: `demo/frames/${slug}/thumb.jpg`,
        publishedAt: h(hoursAgo), createdAt: h(hoursAgo + 1),
      },
    });
  const f1 = await frame(tushar.creator!.id, 'Tushar Hip-hop Groove #1', 'tushar-groove-1', songs[0].id, ['hiphop', 'tushar'], 72, { x: 0.7, y: 0.56, scale: 0.92, mirror: false, depth: 'front' });
  const f2 = await frame(pop.creator!.id, 'Popping Wave', 'popping-wave', songs[1].id, ['popping'], 48, { x: 0.3, y: 0.56, scale: 0.88, mirror: true, depth: 'front' });
  const f3 = await frame(kpop.creator!.id, 'K-Choreo Chorus', 'kchoreo-chorus', songs[1].id, ['kpop'], 24, { x: 0.68, y: 0.58, scale: 0.9, mirror: false, depth: 'front' });

  const fans = await Promise.all(
    ['dancer_mina', 'groove_raj', 'step_jun', 'beat_ana'].map((n, i) =>
      prisma.user.create({ data: { provider: 'GUEST', providerId: `seed-fan-${i}`, nickname: n, country: i % 2 ? 'IN' : 'KR' } }),
    ),
  );

  const posts = [];
  const plan: [number, string, number, number][] = [
    // [fan index, frame id, hours ago, views]
    [0, f1.id, 3, 120], [1, f1.id, 10, 340], [2, f2.id, 20, 80], [3, f3.id, 5, 60], [1, f3.id, 30, 500], [0, f2.id, 50, 40],
  ];
  for (const [i, frameId, ago, views] of plan) {
    posts.push(
      await prisma.post.create({
        data: {
          userId: fans[i].id, frameId, title: `${fans[i].nickname}의 챌린지`, caption: '같이 춰 봤어요!', videoKey: `demo/posts/${fans[i].nickname}-${ago}.mp4`,
          thumbnailKey: `demo/posts/${fans[i].nickname}-${ago}.jpg`, durationMs: 30000, createdAt: h(ago), viewCount: views,
        },
      }),
    );
  }
  for (const f of [f1, f2, f3]) await prisma.frame.update({ where: { id: f.id }, data: { useCount: posts.filter((p) => p.frameId === f.id).length } });

  // 팔로우·좋아요·댓글
  for (const fan of fans) await prisma.follow.create({ data: { followerId: fan.id, followeeId: tushar.id } });
  await prisma.follow.create({ data: { followerId: fans[0].id, followeeId: fans[1].id } });
  const likes: [number, number][] = [[0, 1], [2, 1], [3, 1], [1, 0], [2, 0], [0, 3], [1, 4], [3, 4], [0, 4]];
  for (const [u, p] of likes) await prisma.like.create({ data: { userId: fans[u].id, postId: posts[p].id } });
  const comments: [number, number, string][] = [[0, 1, '멋져요 🔥'], [2, 1, '저도 해 볼게요'], [3, 0, '프레임 너무 좋다'], [1, 4, '최고!']];
  for (const [u, p, body] of comments) await prisma.comment.create({ data: { userId: fans[u].id, postId: posts[p].id, body } });
  for (const [i, p] of posts.entries()) {
    await prisma.post.update({
      where: { id: p.id },
      data: { likeCount: likes.filter(([, x]) => x === i).length, commentCount: comments.filter(([, x]) => x === i).length },
    });
  }
  console.log(`seed ok: creators 3, frames 3, fans ${fans.length}, posts ${posts.length}`);
}

main().finally(() => prisma.$disconnect());
