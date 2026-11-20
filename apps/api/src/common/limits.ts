/**
 * 엔드포인트별 분당 요청 수 제한. RATE_LIMIT_MULTIPLIER로 한꺼번에 늘리거나 줄임
 * (부하 테스트·e2e는 크게, 운영은 1).
 */
export const perMin = (n: number) => ({ default: { limit: Math.max(1, Math.round(n * Number(process.env.RATE_LIMIT_MULTIPLIER ?? 1))), ttl: 60_000 } });
