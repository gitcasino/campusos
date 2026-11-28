
 // AI assistant routes (/api/v1/ai).
// Per spec.md section 7: authorized, tool-based, DB-grounded assistant.
// The LLM never receives arbitrary SQL or credentials; tools are fixed
// server-side functions scoped to the authenticated user's role.

import { Hono } from 'hono';
import { env } from 'hono/adapter';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { requireAuth } from '../auth/middleware';
import { runAssistant, type Role } from '../ai/assistant';
import { createRateLimiter } from '../lib/rateLimit';
import { logWarn } from '../lib/log';
import type { Env } from '../index';
import type { User, Session } from '../auth/config';
import type { Database } from '../db/client';

type V = {
  user?: User;
  session?: Session;
  requestId: string;
  requestSignal?: AbortSignal;
  db: Database;
};

const RATE_LIMIT = 20;
const WINDOW_MS = 60 * 60 * 1000;

/**
 * Transport mapping for orchestration failures:
 * - authorization failures are client-side 403s;
 * - upstream provider throttling is a dependency-side 503 (distinct from the
 *   route's own 429 AI_RATE_LIMITED);
 * - provider timeouts are deadline failures mapped to 504;
 * - all other provider/tool failures remain 502.
 */
function aiFailureStatus(code: string): 403 | 502 | 503 | 504 {
  if (code === 'AI_TOOL_NOT_AUTHORIZED') return 403;
  if (code === 'AI_PROVIDER_RATE_LIMITED') return 503;
  if (code === 'AI_PROVIDER_TIMEOUT') return 504;
  return 502;
}

function rateLimitAi() {
  return createRateLimiter<{ Variables: V }>({
    name: 'ai',
    limit: RATE_LIMIT,
    windowMs: WINDOW_MS,
    code: 'AI_RATE_LIMITED',
    message: 'Too many AI requests. Please try again later.',
  });
}

export function createAiRoutes() {
  const routes = new Hono<{ Bindings: Env; Variables: V }>();

  routes.post(
    '/assistant',
    requireAuth,
    rateLimitAi(),
    zValidator(
      'json',
      z.object({
        question: z.string().min(1).max(500),
        history: z
          .array(
            z.object({
              role: z.enum(['user', 'assistant']),
              text: z.string().max(1000),
            })
          )
          .max(20)
          .optional(),
      })
    ),
    async (c) => {
      const user = c.get('user')!;
      const db = c.get('db');
      const { question, history } = c.req.valid('json');

      // Read environment variables through Hono's adapter so this route
      // uses the same environment access pattern as the API entry point.
      const runtimeEnv = env<Env>(c);
      const apiKey = runtimeEnv.OPENROUTER_API_KEY;

      if (!apiKey) {
        // AI is optional per spec.md 7.2/7.4 — a controlled state, not a crash.
        logWarn('ai.unavailable', { requestId: c.get('requestId') });

        return c.json(
          {
            error: {
              code: 'AI_UNAVAILABLE',
              message: 'The AI assistant is not configured for this environment.',
              requestId: c.get('requestId'),
            },
          },
          503
        );
      }

      const result = await runAssistant({
        apiKey,
        // Default must support native tool calling (spec.md 9.2) — the
        // configured model advertises `tools`/`tool_choice` on OpenRouter.
        model: runtimeEnv.OPENROUTER_MODEL || 'google/gemini-2.5-flash-lite',
        db,
        user: { id: user.id, role: user.role as Role, name: user.name },
        question,
        history,
        requestId: c.get('requestId'),
        signal: c.get('requestSignal'),
      });

      if (!result.ok) {
        logWarn('ai.failed', {
          requestId: c.get('requestId'),
          code: result.code,
        });

        return c.json(
          {
            error: {
              code: result.code,
              message: result.message,
              requestId: c.get('requestId'),
            },
          },
          aiFailureStatus(result.code)
        );
      }

      return c.json({
        answer: result.answer,
        tool: result.tool ?? null,
        // "grounded" is honest: only tool-backed answers are DB-grounded.
        grounded: Boolean(result.tool),
        data: result.data ?? null,
      });
    }
  );

  return routes;
}

