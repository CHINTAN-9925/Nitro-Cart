import { buildApp } from './app';
import { config } from './config';
import { runMigrations } from './db/migrate';
import { startMatchmakingLoop } from './services/MatchmakingService';
import { closeDb } from './db/connection';
import { closeRedis } from './db/redis';

async function main(): Promise<void> {
  await runMigrations((m) => console.log(`[migrate] ${m}`));

  const app = await buildApp();
  const stopMatchmaking = startMatchmakingLoop();

  await app.listen({ port: config.port, host: config.host });
  console.log(`Nitro Clash api-server on :${config.port}`);

  const shutdown = async (): Promise<void> => {
    stopMatchmaking();
    await app.close();
    await closeDb();
    await closeRedis();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err) => {
  console.error('Fatal: api-server failed to start', err);
  process.exit(1);
});
