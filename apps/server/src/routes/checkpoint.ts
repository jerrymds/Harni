import type { Router } from './router.js';
import type { VerificationStageName } from '@harni/types';
import { LocalOnlyModeError, VALID_VERIFICATION_STAGES } from '@harni/agent-core';
import { readJsonBody, sendJsonError, sendJsonResponse } from '../utils/http.js';
import { resolveContextWorkspaceRoot } from '../utils/workspaceSecurity.js';
import { st } from '../i18n/index.js';

function parseVerificationStages(raw: unknown): VerificationStageName[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const valid = raw.filter(
    (s): s is VerificationStageName =>
      typeof s === 'string' && VALID_VERIFICATION_STAGES.has(s as VerificationStageName),
  );
  return valid.length > 0 ? valid : undefined;
}

export function registerCheckpointRoutes(router: Router): void {
  // GET /api/checkpoints - List all checkpoints for current workspace
  router.get('/api/checkpoints', ({ res, url, ctx, locale }) => {
    try {
      const requestedRoot = url.searchParams.get('workspaceRoot') || undefined;
      const workspaceRoot = resolveContextWorkspaceRoot(ctx, requestedRoot);
      const checkpoints = ctx.engine.getCheckpoints(workspaceRoot);
      sendJsonResponse(res, 200, { checkpoints });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, { checkpoints: [] }, locale);
    }
  });

  // POST /api/checkpoints/rollback - One-click rollback to checkpoint
  router.post('/api/checkpoints/rollback', async ({ req, res, ctx, locale }) => {
    try {
      const body = await readJsonBody<{ sessionId?: string; checkpointId?: string }>(
        req,
        ctx.readBodyOpts,
      );
      const result = await ctx.engine.rollbackCheckpoint(body?.sessionId, body?.checkpointId);
      sendJsonResponse(res, result.success ? 200 : 400, result);
    } catch (err: unknown) {
      if (err instanceof LocalOnlyModeError) {
        sendJsonResponse(res, 403, {
          success: false,
          code: 'LOCAL_ONLY_MODE_BLOCKED',
          error: err.message,
          message: err.message,
        });
        return;
      }
      const errorMsg = err instanceof Error ? err.message : String(err);
      sendJsonError(res, err, 500, { success: false, message: errorMsg }, locale);
    }
  });

  // POST /api/checkpoints/prune - Prune old checkpoints and stale worktree branches
  router.post('/api/checkpoints/prune', async ({ req, res, ctx, locale }) => {
    try {
      const body = await readJsonBody<{ workspaceRoot?: string; maxRetained?: number }>(
        req,
        ctx.readBodyOpts,
      );
      const authorizedRoot = resolveContextWorkspaceRoot(ctx, body?.workspaceRoot);
      const result = await ctx.engine.pruneCheckpointsAndBranches(
        authorizedRoot,
        body?.maxRetained,
      );
      sendJsonResponse(res, 200, { success: true, ...result });
    } catch (err: unknown) {
      if (err instanceof LocalOnlyModeError) {
        sendJsonResponse(res, 403, {
          success: false,
          code: 'LOCAL_ONLY_MODE_BLOCKED',
          error: err.message,
          message: err.message,
        });
        return;
      }
      const errorMsg = err instanceof Error ? err.message : String(err);
      sendJsonError(res, err, 500, { success: false, message: errorMsg }, locale);
    }
  });

  // POST /api/verification/run - Run unified multi-stage verification pipeline
  router.post('/api/verification/run', async ({ req, res, ctx, locale }) => {
    try {
      let body: { workspaceRoot?: unknown; stages?: unknown; failFast?: unknown };
      try {
        body = await readJsonBody<{
          workspaceRoot?: unknown;
          stages?: unknown;
          failFast?: unknown;
        }>(req, ctx.readBodyOpts);
      } catch (err: unknown) {
        if (err instanceof SyntaxError) {
          sendJsonResponse(res, 400, { error: st(locale, 'http.invalidJsonBody') });
          return;
        }
        throw err;
      }

      const requestedRoot =
        typeof body?.workspaceRoot === 'string' && body.workspaceRoot.trim()
          ? body.workspaceRoot.trim()
          : undefined;
      const authorizedRoot = resolveContextWorkspaceRoot(ctx, requestedRoot);
      const stages = parseVerificationStages(body?.stages);
      const failFast = typeof body?.failFast === 'boolean' ? body.failFast : undefined;

      const report = await ctx.engine.runVerification(authorizedRoot, {
        stages,
        failFast,
      });
      sendJsonResponse(res, 200, report);
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // GET /api/verification/latest - Get latest cached verification report for workspace
  router.get('/api/verification/latest', ({ res, url, ctx, locale }) => {
    try {
      const requestedRoot = url.searchParams.get('workspaceRoot') || undefined;
      const authorizedRoot = resolveContextWorkspaceRoot(ctx, requestedRoot);
      const report = ctx.engine.getLatestVerificationReport(authorizedRoot);
      sendJsonResponse(res, 200, { report });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, { report: null }, locale);
    }
  });

  // POST /api/worktrees/merge - Merge isolated worktree changes
  router.post('/api/worktrees/merge', async ({ req, res, ctx, locale }) => {
    try {
      const body = await readJsonBody<{
        sessionId?: unknown;
        commitMessage?: unknown;
        verifyBeforeMerge?: unknown;
        force?: unknown;
        stages?: unknown;
      }>(req, ctx.readBodyOpts);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        sendJsonResponse(res, 400, { success: false, message: st(locale, 'http.bodyMustBeJsonObject') });
        return;
      }
      if (typeof body.sessionId !== 'string' || !body.sessionId.trim()) {
        sendJsonResponse(res, 400, { success: false, message: st(locale, 'common.missingSessionId') });
        return;
      }
      if (
        (body.commitMessage !== undefined && typeof body.commitMessage !== 'string') ||
        (body.verifyBeforeMerge !== undefined && typeof body.verifyBeforeMerge !== 'boolean') ||
        (body.force !== undefined && typeof body.force !== 'boolean')
      ) {
        sendJsonResponse(res, 400, {
          success: false,
          message: st(locale, 'checkpoint.invalidRequestField'),
        });
        return;
      }
      const sessionId = body.sessionId.trim();
      const commitMessage = typeof body.commitMessage === 'string' ? body.commitMessage : undefined;
      const stages = parseVerificationStages(body.stages);
      const hasMergeOptions =
        body.verifyBeforeMerge !== undefined ||
        body.force !== undefined ||
        stages !== undefined;
      const result = hasMergeOptions
        ? await ctx.engine.mergeWorktree(sessionId, commitMessage, {
            verifyBeforeMerge: body.verifyBeforeMerge,
            force: body.force,
            stages,
          })
        : await ctx.engine.mergeWorktree(sessionId, commitMessage);
      const statusCode = result.success ? 200 : result.blockedByVerification ? 422 : 400;
      sendJsonResponse(res, statusCode, result);
    } catch (err: unknown) {
      if (err instanceof LocalOnlyModeError) {
        sendJsonResponse(res, 403, {
          success: false,
          code: 'LOCAL_ONLY_MODE_BLOCKED',
          error: err.message,
          message: err.message,
        });
        return;
      }
      const errorMsg = err instanceof Error ? err.message : String(err);
      sendJsonError(res, err, 500, { success: false, message: errorMsg }, locale);
    }
  });

  // POST /api/worktrees/discard - Discard isolated worktree
  router.post('/api/worktrees/discard', async ({ req, res, ctx, locale }) => {
    try {
      const body = await readJsonBody<{ sessionId?: unknown }>(req, ctx.readBodyOpts);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        sendJsonResponse(res, 400, { success: false, message: st(locale, 'http.bodyMustBeJsonObject') });
        return;
      }
      if (typeof body.sessionId !== 'string' || !body.sessionId.trim()) {
        sendJsonResponse(res, 400, { success: false, message: st(locale, 'common.missingSessionId') });
        return;
      }
      const result = await ctx.engine.discardWorktree(body.sessionId.trim());
      sendJsonResponse(res, result.success ? 200 : 400, result);
    } catch (err: unknown) {
      if (err instanceof LocalOnlyModeError) {
        sendJsonResponse(res, 403, {
          success: false,
          code: 'LOCAL_ONLY_MODE_BLOCKED',
          error: err.message,
          message: err.message,
        });
        return;
      }
      const errorMsg = err instanceof Error ? err.message : String(err);
      sendJsonError(res, err, 500, { success: false, message: errorMsg }, locale);
    }
  });

  // GET /api/worktrees - List all active session and swarm worktrees
  router.get('/api/worktrees', ({ res, ctx, locale }) => {
    try {
      const worktrees = ctx.engine.listActiveWorktrees();
      sendJsonResponse(res, 200, { worktrees });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, { worktrees: [] }, locale);
    }
  });

  // POST /api/worktrees/create-pr - Auto-commit, push branch, and create a PR via gh CLI
  router.post('/api/worktrees/create-pr', async ({ req, res, ctx, locale }) => {
    try {
      let body: {
        workspaceRoot?: unknown;
        branch?: unknown;
        baseBranch?: unknown;
        title?: unknown;
        body?: unknown;
        draft?: unknown;
      };
      try {
        body = await readJsonBody<{
          workspaceRoot?: unknown;
          branch?: unknown;
          baseBranch?: unknown;
          title?: unknown;
          body?: unknown;
          draft?: unknown;
        }>(req, ctx.readBodyOpts);
      } catch (err: unknown) {
        if (err instanceof SyntaxError) {
          sendJsonResponse(res, 400, {
            success: false,
            message: st(locale, 'http.invalidJsonBody'),
          });
          return;
        }
        throw err;
      }

      const requestedRoot =
        typeof body?.workspaceRoot === 'string' && body.workspaceRoot.trim()
          ? body.workspaceRoot.trim()
          : undefined;
      const authorizedRoot = resolveContextWorkspaceRoot(ctx, requestedRoot);

      const result = await ctx.engine.createWorktreePullRequest({
        workspaceRoot: authorizedRoot,
        branch: typeof body?.branch === 'string' && body.branch.trim() ? body.branch.trim() : undefined,
        baseBranch:
          typeof body?.baseBranch === 'string' && body.baseBranch.trim()
            ? body.baseBranch.trim()
            : undefined,
        title: typeof body?.title === 'string' && body.title.trim() ? body.title.trim() : undefined,
        body: typeof body?.body === 'string' && body.body.trim() ? body.body.trim() : undefined,
        draft: typeof body?.draft === 'boolean' ? body.draft : undefined,
      });

      sendJsonResponse(res, result.success ? 200 : 400, result);
    } catch (err: unknown) {
      if (err instanceof LocalOnlyModeError) {
        sendJsonResponse(res, 403, {
          success: false,
          code: 'LOCAL_ONLY_MODE_BLOCKED',
          error: err.message,
          message: err.message,
        });
        return;
      }
      const errorMsg = err instanceof Error ? err.message : String(err);
      sendJsonError(res, err, 500, { success: false, message: errorMsg }, locale);
    }
  });

  // GET /api/worktrees/:sessionId - Get active worktree info
  router.get('/api/worktrees/:sessionId', ({ res, params, ctx, locale }) => {
    try {
      const info = ctx.engine.getActiveWorktree(params.sessionId);
      sendJsonResponse(res, 200, { worktree: info });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, undefined, locale);
    }
  });

  // GET /api/git/branches - List local Git branches
  router.get('/api/git/branches', async ({ res, url, ctx, locale }) => {
    try {
      const requestedRoot = url.searchParams.get('workspaceRoot') || undefined;
      const workspaceRoot = resolveContextWorkspaceRoot(ctx, requestedRoot);
      const result = await ctx.engine.listBranches(workspaceRoot);
      sendJsonResponse(res, 200, result);
    } catch (err: unknown) {
      sendJsonError(
        res,
        err,
        500,
        {
          isGitRepo: false,
          currentBranch: '',
          branches: [],
        },
        locale,
      );
    }
  });

  // POST /api/git/branches/switch - Switch or create Git branch
  router.post('/api/git/branches/switch', async ({ req, res, ctx, locale }) => {
    try {
      const body = await readJsonBody<{
        workspaceRoot?: unknown;
        branch?: unknown;
        create?: unknown;
      }>(req, ctx.readBodyOpts);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        sendJsonResponse(res, 400, {
          success: false,
          currentBranch: '',
          message: st(locale, 'http.bodyMustBeJsonObject'),
        });
        return;
      }
      if (typeof body.branch !== 'string' || !body.branch.trim()) {
        sendJsonResponse(res, 400, {
          success: false,
          currentBranch: '',
          message: st(locale, 'checkpoint.missingBranchName'),
        });
        return;
      }
      if (
        (body.workspaceRoot !== undefined && typeof body.workspaceRoot !== 'string') ||
        (body.create !== undefined && typeof body.create !== 'boolean')
      ) {
        sendJsonResponse(res, 400, {
          success: false,
          currentBranch: '',
          message: st(locale, 'checkpoint.invalidRequestField'),
        });
        return;
      }
      const targetRoot = resolveContextWorkspaceRoot(
        ctx,
        typeof body.workspaceRoot === 'string' ? body.workspaceRoot : undefined,
      );
      const result = await ctx.engine.switchBranch(body.branch, {
        workspaceRoot: targetRoot,
        create: typeof body.create === 'boolean' ? body.create : undefined,
      });
      if (result.success) {
        ctx.fsService.invalidateCache(targetRoot);
        ctx.fsService.notifyTreeChange(targetRoot);
      }
      sendJsonResponse(res, result.success ? 200 : 400, result);
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      sendJsonError(
        res,
        err,
        500,
        {
          success: false,
          currentBranch: '',
          message: errorMsg,
        },
        locale,
      );
    }
  });

  // GET /api/git/changes - List working tree changed files and diff stats
  router.get('/api/git/changes', async ({ res, url, ctx, locale }) => {
    try {
      const requestedRoot = url.searchParams.get('workspaceRoot') || undefined;
      const workspaceRoot = resolveContextWorkspaceRoot(ctx, requestedRoot);
      const result = await ctx.engine.getWorkingTreeChanges(workspaceRoot);
      sendJsonResponse(res, 200, result);
    } catch (err: unknown) {
      sendJsonError(
        res,
        err,
        500,
        {
          isGitRepo: false,
          files: [],
          totalAdditions: 0,
          totalDeletions: 0,
        },
        locale,
      );
    }
  });

  // GET /api/git/file-diff - Get HEAD vs working tree file contents
  router.get('/api/git/file-diff', async ({ res, url, ctx, locale }) => {
    try {
      const requestedRoot = url.searchParams.get('workspaceRoot') || undefined;
      const workspaceRoot = resolveContextWorkspaceRoot(ctx, requestedRoot);
      const filePath = url.searchParams.get('path') || '';
      if (!filePath.trim()) {
        sendJsonResponse(res, 400, { error: st(locale, 'checkpoint.missingPathQuery') });
        return;
      }
      const diff = await ctx.engine.getFileDiffContents(filePath, workspaceRoot);
      sendJsonResponse(res, 200, diff);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      const defaultStatus = /Path traversal denied/i.test(msg)
        ? 403
        : /Invalid file path/i.test(msg)
          ? 400
          : 500;
      sendJsonError(res, err, defaultStatus, undefined, locale);
    }
  });

  // POST /api/git/revert-file - Revert a single file in working tree
  router.post('/api/git/revert-file', async ({ req, res, ctx, locale }) => {
    try {
      const body = await readJsonBody<{
        workspaceRoot?: unknown;
        path?: unknown;
      }>(req, ctx.readBodyOpts);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        sendJsonResponse(res, 400, {
          success: false,
          path: '',
          message: st(locale, 'http.bodyMustBeJsonObject'),
        });
        return;
      }
      if (typeof body.path !== 'string' || !body.path.trim()) {
        sendJsonResponse(res, 400, {
          success: false,
          path: '',
          message: st(locale, 'checkpoint.missingFilePath'),
        });
        return;
      }
      if (body.workspaceRoot !== undefined && typeof body.workspaceRoot !== 'string') {
        sendJsonResponse(res, 400, {
          success: false,
          path: '',
          message: st(locale, 'checkpoint.invalidRequestField'),
        });
        return;
      }
      const targetRoot = resolveContextWorkspaceRoot(
        ctx,
        typeof body.workspaceRoot === 'string' ? body.workspaceRoot : undefined,
      );
      const result = await ctx.engine.revertSingleFile(body.path, targetRoot);
      if (result.success) {
        ctx.fsService.invalidateCache(targetRoot);
        ctx.fsService.notifyTreeChange(targetRoot);
      }
      sendJsonResponse(res, result.success ? 200 : 400, result);
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      const defaultStatus = /Path traversal denied/i.test(errorMsg)
        ? 403
        : /Invalid file path/i.test(errorMsg)
          ? 400
          : 500;
      sendJsonError(
        res,
        err,
        defaultStatus,
        {
          success: false,
          path: '',
          message: errorMsg,
        },
        locale,
      );
    }
  });
}
