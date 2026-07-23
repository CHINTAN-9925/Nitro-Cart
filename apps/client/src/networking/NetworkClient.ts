import {
  MsgTag,
  decodeDeath,
  decodeHitConfirm,
  decodeMatchEnd,
  decodeMatchState,
  decodeNova,
  decodeObjective,
  decodePickupCollected,
  decodePlayerJoined,
  decodePlayerLeft,
  decodeRespawn,
  decodeShotFired,
  decodeSnapshot,
  encodeInput,
  readTag,
  type DeathMsg,
  type HitConfirmMsg,
  type JoinInfo,
  type MatchEndMsg,
  type MatchStateMsg,
  type NovaMsg,
  type ObjectiveState,
  type PickupCollectedMsg,
  type PlayerInput,
  type RespawnMsg,
  type ShotFiredMsg,
  type WireSnapshot,
} from '@nitro-clash/shared';

/**
 * Thin binary WebSocket transport: streams inputs up, decodes server messages
 * down, and dispatches them to callbacks the Engine assigns. Owns no game
 * state — the Engine owns the SnapshotBuffer, prediction, interpolation, and all
 * combat/UI reactions to these events.
 */
export class NetworkClient {
  private socket: WebSocket | null = null;

  onSnapshot: (snapshot: WireSnapshot) => void = () => {};
  onPlayerJoined: (info: JoinInfo) => void = () => {};
  onPlayerLeft: (netId: number) => void = () => {};
  onHitConfirm: (m: HitConfirmMsg) => void = () => {};
  onShotFired: (m: ShotFiredMsg) => void = () => {};
  onDeath: (m: DeathMsg) => void = () => {};
  onRespawn: (m: RespawnMsg) => void = () => {};
  onPickupCollected: (m: PickupCollectedMsg) => void = () => {};
  onMatchState: (m: MatchStateMsg) => void = () => {};
  onMatchEnd: (m: MatchEndMsg) => void = () => {};
  onObjective: (m: ObjectiveState) => void = () => {};
  onNova: (m: NovaMsg) => void = () => {};

  connect(url: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.binaryType = 'arraybuffer';
      this.socket = socket;

      socket.onopen = () => resolve();
      socket.onerror = (e) => reject(e);
      socket.onmessage = (event) => {
        if (event.data instanceof ArrayBuffer) this.handleMessage(event.data);
      };
      socket.onclose = () => {
        this.socket = null;
      };
    });
  }

  get connected(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  sendInput(input: PlayerInput): void {
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(encodeInput(input));
    }
  }

  disconnect(): void {
    this.socket?.close();
    this.socket = null;
  }

  private handleMessage(buf: ArrayBuffer): void {
    switch (readTag(buf)) {
      case MsgTag.Snapshot:
        this.onSnapshot(decodeSnapshot(buf));
        break;
      case MsgTag.PlayerJoined:
        this.onPlayerJoined(decodePlayerJoined(buf));
        break;
      case MsgTag.PlayerLeft:
        this.onPlayerLeft(decodePlayerLeft(buf));
        break;
      case MsgTag.HitConfirm:
        this.onHitConfirm(decodeHitConfirm(buf));
        break;
      case MsgTag.ShotFired:
        this.onShotFired(decodeShotFired(buf));
        break;
      case MsgTag.Death:
        this.onDeath(decodeDeath(buf));
        break;
      case MsgTag.Respawn:
        this.onRespawn(decodeRespawn(buf));
        break;
      case MsgTag.PickupCollected:
        this.onPickupCollected(decodePickupCollected(buf));
        break;
      case MsgTag.MatchState:
        this.onMatchState(decodeMatchState(buf));
        break;
      case MsgTag.MatchEnd:
        this.onMatchEnd(decodeMatchEnd(buf));
        break;
      case MsgTag.Objective:
        this.onObjective(decodeObjective(buf));
        break;
      case MsgTag.Nova:
        this.onNova(decodeNova(buf));
        break;
    }
  }
}
