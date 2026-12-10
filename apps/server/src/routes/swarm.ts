import type { Router } from './router.js';
import { readJsonBody, sendJsonError, sendJsonResponse } from '../utils/http.js';
import { st } from '../i18n/index.js';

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
      let body: { subagentId?: unknown; action?: unknown; commitMessage?: unknown };
      try {
        body = await readJsonBody<{
          subagentId?: unknown;
          action?: unknown;
          commitMessage?: unknown;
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
      const result = await ctx.engine.manageSwarmWorktree(
        sessionId,
        body.subagentId.trim(),
        body.action,
        commitMessage,
      );
      sendJsonResponse(res, result.success ? 200 : 400, result);
    } catch (err: unknown) {
      sendJsonError(res, err, 500, { success: false }, locale);
    }
  });
}
