# Nitro Clash

Browser-based multiplayer combat kart game. **Stack:** Three.js + Rapier.js · Node.js · PostgreSQL · Redis.

Spec & playbook live in [`.claude/`](.claude/).

## Status

- **Phase 0 — Foundation:** monorepo, client render loop, Rapier physics, shared package. ✅
- **Phase 1 — Driving Prototype:** kart, input, camera, arena, HUD. ✅ (this build)
- Phase 2+ (networking, combat): not started.

## Workspaces

```
apps/client        Three.js + Rapier single-player driving prototype
packages/shared    Shared constants, types, kart & weapon tables
```

> `apps/game-server` and `apps/api-server` are introduced in Phase 2 and are intentionally absent from this Phase 1 build.

## Run

```bash
npm install
npm run dev        # client on http://localhost:5173
```

Drive with **WASD** / arrow keys (or a gamepad). **Space** (or **F**) = fire, **Shift** = brake.

## Verify

```bash
npm run typecheck  # strict tsc, no emit
npm run build      # vite production build
npm run lint       # eslint
```
