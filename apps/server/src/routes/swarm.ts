import type { Router } from './router.js';
import { readJsonBody, sendJsonError, sendJsonResponse } from '../utils/http.js';

export function registerSwarmRoutes(router: Router): void {
  // GET /api/swarm/:sessionId - Return current swarm board state
  router.get('/api/swarm/:sessionId', ({ res, params, ctx }) => {
    try {
      const sessionId = decodeURIComponent(params.sessionId || '');
      if (!sessionId) {
        sendJsonResponse(res, 400, { error: 'Missing sessionId' });
        return;
      }
      const board = ctx.engine.getSwarmBoardService().getBoardState(sessionId);
      sendJsonResponse(res, 200, board);
    } catch (err: unknown) {
      sendJsonError(res, err);
    }
  });

  // POST /api/swarm/:sessionId/messages - Post a user message to the swarm board
  router.post('/api/swarm/:sessionId/messages', async ({ req, res, params, ctx }) => {
    try {
      const sessionId = decodeURIComponent(params.sessionId || '');
      if (!sessionId) {
        sendJsonResponse(res, 400, { error: 'Missing sessionId' });
        return;
      }
      let body: { content?: unknown; channel?: unknown };
      try {
        body = await readJsonBody<{ content?: unknown; channel?: unknown }>(req, ctx.readBodyOpts);
      } catch (err: unknown) {
        if (err instanceof SyntaxError) {
          sendJsonResponse(res, 400, { error: 'Invalid JSON request body' });
          return;
        }
        throw err;
      }

      if (!body || typeof body.content !== 'string' || !body.content.trim()) {
        sendJsonResponse(res, 400, { error: 'Missing or invalid message content' });
        return;
      }
      const channel = typeof body.channel === 'string' && body.channel.trim()
        ? body.channel.trim()
        : undefined;

      const message = ctx.engine.postUserSwarmMessage(sessionId, body.content, channel);
      sendJsonResponse(res, 200, { success: true, message });
    } catch (err: unknown) {
      sendJsonError(res, err);
    }
  });

  // POST /api/swarm/:sessionId/model - Switch model for a swarm member
  router.post('/api/swarm/:sessionId/model', async ({ req, res, params, ctx }) => {
    try {
      const sessionId = decodeURIComponent(params.sessionId || '');
      if (!sessionId) {
        sendJsonResponse(res, 400, { success: false, message: 'Missing sessionId' });
        return;
      }
      let body: { name?: unknown; model?: unknown };
      try {
        body = await readJsonBody<{ name?: unknown; model?: unknown }>(req, ctx.readBodyOpts);
      } catch (err: unknown) {
        if (err instanceof SyntaxError) {
          sendJsonResponse(res, 400, { success: false, message: 'Invalid JSON request body' });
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
          message: 'Both name and model must be non-empty strings',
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
      sendJsonError(res, err, 500, { success: false });
    }
  });

  // POST /api/swarm/:sessionId/worktree - Merge or discard a swarm member's worktree
  router.post('/api/swarm/:sessionId/worktree', async ({ req, res, params, ctx }) => {
    try {
      const sessionId = decodeURIComponent(params.sessionId || '');
      if (!sessionId) {
        sendJsonResponse(res, 400, { success: false, message: 'Missing sessionId' });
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
          sendJsonResponse(res, 400, { success: false, message: 'Invalid JSON request body' });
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
          message: "Invalid payload: requires subagentId and action ('merge' | 'discard')",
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
      sendJsonError(res, err, 500, { success: false });
    }
  });
}
