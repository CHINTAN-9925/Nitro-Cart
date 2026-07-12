import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import { config } from './config';
import { authPlugin } from './plugins/auth';
import { ApiError } from './util/validation';
import { registerAuthRoutes } from './routes/auth';
import { registerPlayerRoutes } from './routes/players';
import { registerMatchRoutes } from './routes/matches';
import { registerInventoryRoutes } from './routes/inventory';
import { registerShopRoutes } from './routes/shop';
import { registerChallengeRoutes } from './routes/challenges';
import { registerLeaderboardRoutes } from './routes/leaderboard';
import { registerMatchmakingRoutes } from './routes/matchmaking';
import { registerBattlePassRoutes } from './routes/battlepass';

const startedAt = Date.now();

/** Build a fully-wired Fastify instance (no listen) — used by server.ts and tests. */
export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });

  await app.register(cors, { origin: config.corsOrigin });
  await app.register(rateLimit, {
    max: Number(process.env.RATE_LIMIT_MAX ?? 300),
    timeWindow: '1 minute',
  });
  await app.register(authPlugin);

  // Uniform error shape; ApiError carries its own status code.
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ApiError) {
      return reply.status(err.statusCode).send({ error: err.message });
    }
    if ((err as { statusCode?: number }).statusCode === 429) {
      return reply.status(429).send({ error: 'Too many requests' });
    }
    app.log.error(err);
    return reply.status(500).send({ error: 'Internal Server Error' });
  });

  app.get('/health', async () => ({
    status: 'ok',
    uptime: Math.floor((Date.now() - startedAt) / 1000),
  }));

  await registerAuthRoutes(app);
  await registerPlayerRoutes(app);
  await registerMatchRoutes(app);
  await registerInventoryRoutes(app);
  await registerShopRoutes(app);
  await registerChallengeRoutes(app);
  await registerLeaderboardRoutes(app);
  await registerMatchmakingRoutes(app);
  await registerBattlePassRoutes(app);

  return app;
}
