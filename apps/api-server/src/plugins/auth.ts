import fp from 'fastify-plugin';
import fastifyJwt from '@fastify/jwt';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config';

// JWT payload shape. `typ` distinguishes access from refresh tokens so a refresh
// token can never be used as an access token and vice-versa.
export interface TokenPayload {
  sub: string; // playerId
  typ: 'access' | 'refresh';
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: TokenPayload;
    user: TokenPayload;
  }
}

declare module 'fastify' {
  interface FastifyInstance {
    /** preHandler: requires a valid *access* JWT; sets request.user. */
    authenticate: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    /** preHandler: requires the server-to-server shared secret header. */
    authenticateService: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
    signAccess: (playerId: string) => string;
    signRefresh: (playerId: string) => string;
  }
}

/** Registers JWT verification + the two auth guards used across routes. */
export const authPlugin = fp(async (app) => {
  await app.register(fastifyJwt, { secret: config.jwtSecret });

  app.decorate('signAccess', (playerId: string) =>
    app.jwt.sign({ sub: playerId, typ: 'access' }, { expiresIn: config.accessTokenTtl }),
  );
  app.decorate('signRefresh', (playerId: string) =>
    app.jwt.sign({ sub: playerId, typ: 'refresh' }, { expiresIn: config.refreshTokenTtl }),
  );

  app.decorate('authenticate', async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      const payload = await req.jwtVerify<TokenPayload>();
      if (payload.typ !== 'access') {
        return reply.status(401).send({ error: 'Unauthorized' });
      }
    } catch {
      return reply.status(401).send({ error: 'Unauthorized' });
    }
  });

  app.decorate('authenticateService', async (req: FastifyRequest, reply: FastifyReply) => {
    const secret = req.headers['x-match-secret'];
    if (secret !== config.matchReportSecret) {
      return reply.status(401).send({ error: 'Unauthorized' });
    }
  });
});
