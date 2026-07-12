import type { FastifyInstance } from 'fastify';
import { dequeue, enqueue, status } from '../services/MatchmakingService';

export async function registerMatchmakingRoutes(app: FastifyInstance): Promise<void> {
  app.post('/matchmaking/queue', { preHandler: [app.authenticate] }, async (req) => {
    await enqueue(req.user.sub);
    return status(req.user.sub);
  });

  app.delete('/matchmaking/queue', { preHandler: [app.authenticate] }, async (req) => {
    await dequeue(req.user.sub);
    return { state: 'idle' as const };
  });

  app.get('/matchmaking/status', { preHandler: [app.authenticate] }, async (req) => {
    return status(req.user.sub);
  });
}
