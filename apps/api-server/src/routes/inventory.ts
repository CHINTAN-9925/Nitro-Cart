import type { FastifyInstance } from 'fastify';
import type { EquipRequest } from '@nitro-clash/shared';
import { ApiError } from '../util/validation';
import { equip, getInventory, getLoadout } from '../services/InventoryService';

export async function registerInventoryRoutes(app: FastifyInstance): Promise<void> {
  app.get('/inventory', { preHandler: [app.authenticate] }, async (req) => {
    return { items: await getInventory(req.user.sub) };
  });

  app.get('/inventory/loadout', { preHandler: [app.authenticate] }, async (req) => {
    return { loadout: await getLoadout(req.user.sub) };
  });

  app.post<{ Body: EquipRequest }>('/inventory/equip', { preHandler: [app.authenticate] }, async (req) => {
    const { slot, itemId } = req.body ?? {};
    if (!slot || !itemId) throw new ApiError(400, 'Missing slot or itemId');
    return { loadout: await equip(req.user.sub, slot, itemId) };
  });
}
