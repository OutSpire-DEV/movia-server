import { Logger } from '@nestjs/common';

/**
 * Render Workflows 실행(https://render.com/docs/workflows-running).
 * RENDER_API_KEY와 RENDER_WORKFLOW(워크플로 서비스 slug)가 있으면 작업이 생기는 즉시 그 작업 하나만 처리하는 run을 띄움.
 * 없으면 아무것도 안 함 → 기존처럼 워커가 /internal/.../claim 으로 가져감(로컬·시험).
 * 실패해도 작업은 QUEUED로 남아 워커·다음 실행이 가져가므로 요청을 막지 않음.
 */
const log = new Logger('Workflows');

export function workflowsEnabled() {
  return !!(process.env.RENDER_API_KEY && process.env.RENDER_WORKFLOW);
}

export async function startWorkflowTask(task: 'make_frame' | 'composite_post' | 'render_edit', jobId: string, fetcher: typeof fetch = fetch) {
  if (!workflowsEnabled()) return null;
  const slug = `${process.env.RENDER_WORKFLOW}/${task}`;
  try {
    const r = await fetcher(`${process.env.RENDER_API_URL ?? 'https://api.render.com/v1'}/task-runs`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RENDER_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ task: slug, input: [jobId], idempotencyKey: `${task}-${jobId}` }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) {
      log.warn(`task run 실패 ${slug} ${r.status}`);
      return null;
    }
    const j: any = await r.json().catch(() => ({}));
    return (j?.id ?? j?.taskRunId ?? null) as string | null;
  } catch (e: any) {
    log.warn(`task run 오류 ${slug}: ${e?.message}`);
    return null;
  }
}
