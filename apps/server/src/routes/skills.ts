import type { Router } from './router.js';
import { sendJsonError, sendJsonResponse } from '../utils/http.js';

export function registerSkillsRoutes(router: Router): void {
  // --- Skills REST Endpoints ---
  router.get('/api/skills', async ({ res, ctx, locale }) => {
    try {
      const skillRegistry = ctx.engine.getSkillRegistry();
      await skillRegistry.discoverWorkspaceSkills(ctx.workspaceRoot);
      const skills = skillRegistry.getAllSkills();
      sendJsonResponse(res, 200, { skills });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, { skills: [] }, locale);
    }
  });

  router.post('/api/skills/refresh', async ({ res, ctx, locale }) => {
    try {
      const skillRegistry = ctx.engine.getSkillRegistry();
      await skillRegistry.discoverWorkspaceSkills(ctx.workspaceRoot);
      const skills = skillRegistry.getAllSkills();
      sendJsonResponse(res, 200, { success: true, skills });
    } catch (err: unknown) {
      sendJsonError(res, err, 500, { skills: [] }, locale);
    }
  });
}
