import type { FastifyInstance } from 'fastify';
import { getDailyChallenges } from '../services/ChallengeService';

export async function registerChallengeRoutes(app: FastifyInstance): Promise<void> {
  app.get('/challenges/daily', { preHandler: [app.authenticate] }, async (req) => {
    return getDailyChallenges(req.user.sub);
  });
}
