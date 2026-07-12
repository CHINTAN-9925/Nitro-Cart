import type { FastifyInstance } from 'fastify';
import type { LeaderboardScope, LeaderboardType } from '@nitro-clash/shared';
import { ApiError } from '../util/validation';
import { getLeaderboard, getMyRank } from '../services/LeaderboardService';

const TYPES: LeaderboardType[] = ['kills', 'wins', 'score'];

function parseScope(q: unknown): LeaderboardScope {
  return q === 'weekly' ? 'weekly' : 'global';
}
function parseType(t: string): LeaderboardType {
  if (!TYPES.includes(t as LeaderboardType)) throw new ApiError(400, 'Unknown leaderboard type');
  return t as LeaderboardType;
}

export async function registerLeaderboardRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { type: string }; Querystring: { scope?: string; offset?: string; limit?: string } }>(
    '/leaderboard/:type',
    async (req) => {
      const type = parseType(req.params.type);
      const scope = parseScope(req.query.scope);
      const offset = Math.max(0, Number(req.query.offset ?? 0));
      const limit = Math.min(100, Math.max(1, Number(req.query.limit ?? 50)));
      return getLeaderboard(scope, type, offset, limit);
    },
  );

  app.get<{ Params: { type: string }; Querystring: { scope?: string } }>(
    '/leaderboard/:type/me',
    { preHandler: [app.authenticate] },
    async (req) => {
      const type = parseType(req.params.type);
      const scope = parseScope(req.query.scope);
      return getMyRank(scope, type, req.user.sub);
    },
  );
}
