import type { Router } from './router.js';
import type { VerificationStageName } from '@harni/types';
import { VALID_VERIFICATION_STAGES } from '@harni/agent-core';
import { readJsonBody, sendJsonError, sendJsonResponse } from '../utils/http.js';
import { st } from '../i18n/index.js';

function parseVerificationStages(raw: unknown): VerificationStageName[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const valid = raw.filter(
    (s): s is VerificationStageName =>
      typeof s === 'string' && VALID_VERIFICATION_STAGES.has(s as VerificationStageName),
  );
  return valid.length > 0 ? valid : undefined;
}

export function registerSwarmRoutes(router: Router): void {
  // GET /api/swarm/:sessionId - Return current swarm board state
  router.get('/api/swarm/:sessionId', ({ res, params, ctx, locale }) => {
    try {
      const sessionId = params.sessionId || '';
      if (!sessionId) {
        sendJsonResponse(res, 400, { error: st(locale, 'common.missingSessionId') });
        return;
      }
      const board = ctx.engine.getSwarmBoardService().getBoardState(sessionId);
      sendJsonResponse(res, 200, board);
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // POST /api/swarm/:sessionId/messages - Post a user message to the swarm board
  router.post('/api/swarm/:sessionId/messages', async ({ req, res, params, ctx, locale }) => {
    try {
      const sessionId = params.sessionId || '';
      if (!sessionId) {
        sendJsonResponse(res, 400, { error: st(locale, 'common.missingSessionId') });
        return;
      }
      let body: { content?: unknown; channel?: unknown };
      try {
        body = await readJsonBody<{ content?: unknown; channel?: unknown }>(req, ctx.readBodyOpts);
      } catch (err: unknown) {
        if (err instanceof SyntaxError) {
          sendJsonResponse(res, 400, { error: st(locale, 'http.invalidJsonBody') });
          return;
        }
        throw err;
      }

      if (!body || typeof body.content !== 'string' || !body.content.trim()) {
        sendJsonResponse(res, 400, { error: st(locale, 'swarm.invalidMessageContent') });
        return;
      }
      const channel = typeof body.channel === 'string' && body.channel.trim()
        ? body.channel.trim()
        : undefined;

      const message = ctx.engine.postUserSwarmMessage(sessionId, body.content, channel);
      sendJsonResponse(res, 200, { success: true, message });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // POST /api/swarm/:sessionId/model - Switch model for a swarm member
  router.post('/api/swarm/:sessionId/model', async ({ req, res, params, ctx, locale }) => {
    try {
      const sessionId = params.sessionId || '';
      if (!sessionId) {
        sendJsonResponse(res, 400, { success: false, message: st(locale, 'common.missingSessionId') });
        return;
      }
      let body: { name?: unknown; model?: unknown };
      try {
        body = await readJsonBody<{ name?: unknown; model?: unknown }>(req, ctx.readBodyOpts);
      } catch (err: unknown) {
        if (err instanceof SyntaxError) {
          sendJsonResponse(res, 400, { success: false, message: st(locale, 'http.invalidJsonBody') });
          return;
        }
        throw err;
      }

      if (
        !body ||
        typeof body.name !== 'string' ||
        !body.name.trim() ||
        typeof body.model !== 'string' ||
        !body.model.trim()
      ) {
        sendJsonResponse(res, 400, {
          success: false,
          message: st(locale, 'swarm.invalidModelPayload'),
        });
        return;
      }

      const result = await ctx.engine.switchSwarmMemberModel(
        sessionId,
        body.name.trim(),
        body.model.trim(),
      );
      sendJsonResponse(res, result.success ? 200 : 400, result);
    } catch (err: unknown) {
      sendJsonError(res, err, 500, { success: false }, locale);
    }
  });

  // POST /api/swarm/:sessionId/worktree - Merge or discard a swarm member's worktree
  router.post('/api/swarm/:sessionId/worktree', async ({ req, res, params, ctx, locale }) => {
    try {
      const sessionId = params.sessionId || '';
      if (!sessionId) {
        sendJsonResponse(res, 400, { success: false, message: st(locale, 'common.missingSessionId') });
        return;
      }
      let body: {
        subagentId?: unknown;
        action?: unknown;
        commitMessage?: unknown;
        verifyBeforeMerge?: unknown;
        force?: unknown;
        stages?: unknown;
      };
      try {
        body = await readJsonBody<{
          subagentId?: unknown;
          action?: unknown;
          commitMessage?: unknown;
          verifyBeforeMerge?: unknown;
          force?: unknown;
          stages?: unknown;
        }>(req, ctx.readBodyOpts);
      } catch (err: unknown) {
        if (err instanceof SyntaxError) {
          sendJsonResponse(res, 400, { success: false, message: st(locale, 'http.invalidJsonBody') });
          return;
        }
        throw err;
      }

      if (
        !body ||
        typeof body.subagentId !== 'string' ||
        !body.subagentId.trim() ||
        (body.action !== 'merge' && body.action !== 'discard')
      ) {
        sendJsonResponse(res, 400, {
          success: false,
          message: st(locale, 'swarm.invalidWorktreePayload'),
        });
        return;
      }

      const commitMessage =
        typeof body.commitMessage === 'string' && body.commitMessage.trim()
          ? body.commitMessage
          : undefined;
      const hasMergeOptions =
        body.action === 'merge' &&
        (typeof body.verifyBeforeMerge === 'boolean' ||
          typeof body.force === 'boolean' ||
          Array.isArray(body.stages));
      const result = hasMergeOptions
        ? await ctx.engine.manageSwarmWorktree(
            sessionId,
            body.subagentId.trim(),
            body.action,
            commitMessage,
            {
              verifyBeforeMerge:
                typeof body.verifyBeforeMerge === 'boolean'
                  ? body.verifyBeforeMerge
                  : undefined,
              force: typeof body.force === 'boolean' ? body.force : undefined,
              stages: parseVerificationStages(body.stages),
            },
          )
        : await ctx.engine.manageSwarmWorktree(
            sessionId,
            body.subagentId.trim(),
            body.action,
            commitMessage,
          );
      const statusCode = result.success ? 200 : result.blockedByVerification ? 422 : 400;
      sendJsonResponse(res, statusCode, result);
    } catch (err: unknown) {
      sendJsonError(res, err, 500, { success: false }, locale);
    }
  });
}
