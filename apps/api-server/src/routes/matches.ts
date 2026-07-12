import type { FastifyInstance } from 'fastify';
import type { MatchCompleteRequest } from '@nitro-clash/shared';
import { ApiError } from '../util/validation';
import { applyMatchComplete, getMatchHistory } from '../services/ProgressionService';

export async function registerMatchRoutes(app: FastifyInstance): Promise<void> {
  // Server-to-server: only the game-server (holding the shared secret) may report
  // finished matches. A client JWT is NOT accepted here — economy authority.
  app.post<{ Body: MatchCompleteRequest }>(
    '/matches/complete',
    { preHandler: [app.authenticateService] },
    async (req) => {
      const body = req.body;
      if (!body?.matchId || !Array.isArray(body.results)) {
        throw new ApiError(400, 'Invalid match report');
      }
      return applyMatchComplete(body);
    },
  );

  app.get('/matches/history', { preHandler: [app.authenticate] }, async (req) => {
    return { matches: await getMatchHistory(req.user.sub) };
  });
}
