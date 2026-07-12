import type { FastifyInstance } from 'fastify';
import type { PurchaseRequest } from '@nitro-clash/shared';
import { ApiError } from '../util/validation';
import { getShop, purchase } from '../services/ShopService';

export async function registerShopRoutes(app: FastifyInstance): Promise<void> {
  app.get('/shop/items', { preHandler: [app.authenticate] }, async (req) => {
    return getShop(req.user.sub);
  });

  app.post<{ Body: PurchaseRequest }>('/shop/purchase', { preHandler: [app.authenticate] }, async (req) => {
    const { itemId, currency } = req.body ?? {};
    if (!itemId || (currency !== 'soft' && currency !== 'premium')) {
      throw new ApiError(400, 'Missing itemId or currency');
    }
    return purchase(req.user.sub, itemId, currency);
  });
}
