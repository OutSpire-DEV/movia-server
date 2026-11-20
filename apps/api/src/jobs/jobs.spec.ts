import { leaseSeconds, MAX_ATTEMPTS, shouldRetry } from './jobs.module';

describe('작업 재시도 규칙', () => {
  it('3번째 시도까지만 다시 큐에', () => {
    expect(MAX_ATTEMPTS).toBe(3);
    expect([1, 2, 3].map((n) => shouldRetry(n))).toEqual([true, true, false]);
  });
  it('임대 시간 기본 15분, 환경변수로 바꿈', () => {
    const old = process.env.JOB_LEASE_SECONDS;
    delete process.env.JOB_LEASE_SECONDS;
    expect(leaseSeconds()).toBe(900);
    process.env.JOB_LEASE_SECONDS = '60';
    expect(leaseSeconds()).toBe(60);
    process.env.JOB_LEASE_SECONDS = old;
  });
});
