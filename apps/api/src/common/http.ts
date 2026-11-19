import {
  ArgumentsHost, CallHandler, Catch, ExceptionFilter, ExecutionContext, HttpException, HttpStatus,
  Injectable, Logger, NestInterceptor,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { map, Observable } from 'rxjs';

/** 모든 성공 응답을 { data, meta? } 모양으로 */
@Injectable()
export class EnvelopeInterceptor implements NestInterceptor {
  intercept(_ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      map((body) => {
        if (body === undefined || body === null) return { data: null };
        if (typeof body === 'object' && 'data' in (body as object)) return body;
        return { data: body };
      }),
    );
  }
}

const CODE: Record<number, string> = {
  400: 'BAD_REQUEST', 401: 'UNAUTHORIZED', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE', 422: 'UNPROCESSABLE', 429: 'TOO_MANY_REQUESTS', 500: 'INTERNAL',
};

/** 모든 오류를 { error: { code, message } } 모양으로 */
@Catch()
export class ErrorFilter implements ExceptionFilter {
  private log = new Logger('Error');
  catch(e: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse();
    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let message = '서버 오류가 발생했습니다';
    let code: string | undefined;
    if (e instanceof HttpException) {
      status = e.getStatus();
      const r = e.getResponse() as any;
      message = Array.isArray(r?.message) ? r.message.join(', ') : r?.message ?? e.message;
      code = r?.code;
    } else if (e instanceof Prisma.PrismaClientKnownRequestError) {
      if (e.code === 'P2002') { status = 409; message = '이미 있는 값입니다'; }
      else if (e.code === 'P2025') { status = 404; message = '찾을 수 없습니다'; }
      else this.log.error(e.message);
    } else {
      this.log.error(e instanceof Error ? e.stack : String(e));
    }
    res.status(status).json({ error: { code: code ?? CODE[status] ?? 'ERROR', message } });
  }
}
