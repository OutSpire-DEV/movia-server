/** 저장소 키 → 공개 URL (R2 공개 버킷/CDN 주소) */
export function mediaUrl(key?: string | null): string | null {
  if (!key) return null;
  if (/^https?:\/\//.test(key)) return key;
  const base = (process.env.PUBLIC_MEDIA_BASE_URL ?? '').replace(/\/$/, '');
  return base ? `${base}/${key}` : key;
}
