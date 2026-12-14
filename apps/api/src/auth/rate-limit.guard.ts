import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import type { Request } from 'express';

const WINDOW_MS = 60 * 1000;
const MAX_PER_WINDOW = 300;

/**
 * Lightweight per-IP rate limit (single-node deployment): protects the public
 * edge from floods while leaving normal telemetry untouched (agents publish
 * every 5–30s). Login has its own stricter brake in AuthService.
 */
@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly hits = new Map<string, { count: number; firstAt: number }>();

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request & { user?: { sub?: string } }>();
    if (req.path === '/health') return true;
    const key = `${req.ip ?? 'unknown'}:${req.user?.sub ?? ''}`;
    const now = Date.now();
    const entry = this.hits.get(key);
    if (!entry || now - entry.firstAt >= WINDOW_MS) {
      this.hits.set(key, { count: 1, firstAt: now });
      return true;
    }
    entry.count += 1;
    if (entry.count > MAX_PER_WINDOW) {
      throw new HttpException('Muitas requisições. Tente de novo em instantes.', HttpStatus.TOO_MANY_REQUESTS);
    }
    return true;
  }
}
