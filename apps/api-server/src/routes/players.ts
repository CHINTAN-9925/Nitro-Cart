import type { FastifyInstance } from 'fastify';
import type { UpdateProfileRequest } from '@nitro-clash/shared';
import { ApiError } from '../util/validation';
import { applyLeavePenalty, getProfile, updateDisplayName } from '../services/PlayerService';

export async function registerPlayerRoutes(app: FastifyInstance): Promise<void> {
  app.get('/players/me', { preHandler: [app.authenticate] }, async (req) => {
    return getProfile(req.user.sub);
  });

  app.patch<{ Body: UpdateProfileRequest }>(
    '/players/me',
    { preHandler: [app.authenticate] },
    async (req) => {
      const { displayName } = req.body ?? {};
      if (displayName === undefined) throw new ApiError(400, 'Nothing to update');
      return updateDisplayName(req.user.sub, displayName);
    },
  );

  // Ranked rage-quit: the client reports its own abandonment; the server applies
  // the rank-point loss + queue ban (authority stays server-side).
  app.post('/players/leave-penalty', { preHandler: [app.authenticate] }, async (req) => {
    return applyLeavePenalty(req.user.sub);
  });
}
