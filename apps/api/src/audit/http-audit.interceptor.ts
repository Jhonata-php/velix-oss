import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable, tap } from 'rxjs';
import type { Request } from 'express';
import { AuditService } from './audit.service';
import { httpActionLabel } from './http-audit.util';

/**
 * Histórico das ações feitas pela tela: toda mudança via HTTP (criar/remover
 * projeto, domínio, variável, servidor...) vira um evento ACTION com quem fez
 * e o resultado. Só método + caminho — nunca o corpo (pode ter senha/token).
 */
@Injectable()
export class HttpAuditInterceptor implements NestInterceptor {
  constructor(private readonly audit: AuditService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest<Request & { user?: { sub: string; email: string } }>();
    const label = httpActionLabel(req.method, req.originalUrl ?? req.url);
    if (!label) return next.handle();
    const started = Date.now();
    const record = (ok: boolean, error?: string) => {
      if (!req.user) return; // rota pública/sem login: não é ação de operador
      void this.audit.record({
        event: 'ACTION',
        userId: req.user.sub,
        email: req.user.email,
        ip: req.ip ?? null,
        metadata: { label, method: req.method, path: (req.originalUrl ?? req.url).split('?')[0], ok, durationMs: Date.now() - started, ...(error ? { error: error.slice(0, 300) } : {}) },
      });
    };
    return next.handle().pipe(
      tap({
        next: () => record(true),
        error: (err: unknown) => record(false, err instanceof Error ? err.message : String(err)),
      }),
    );
  }
}
