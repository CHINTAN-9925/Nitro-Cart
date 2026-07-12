import type { FastifyInstance } from 'fastify';
import { getBattlePassView, purchasePremiumPass } from '../services/BattlePassService';

export async function registerBattlePassRoutes(app: FastifyInstance): Promise<void> {
  app.get('/battlepass', { preHandler: [app.authenticate] }, async (req) => {
    return getBattlePassView(req.user.sub);
  });

  // Buy the premium pass for the active season (premium currency; retroactive grants).
  app.post('/battlepass/purchase', { preHandler: [app.authenticate] }, async (req) => {
    return purchasePremiumPass(req.user.sub);
  });
}
