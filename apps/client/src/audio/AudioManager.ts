import * as THREE from 'three';

/**
 * Spatial audio manager (Feature 5.6). Wraps Three.js `AudioListener` /
 * `PositionalAudio` for world-positioned SFX and a non-spatial channel for UI /
 * own-weapon sounds, plus a music channel with volume categories persisted to
 * localStorage.
 *
 * NOTE: this is the Phase-5 scaffold — the wiring (listener attached to the
 * camera, buffers loaded, calls from combat/UI) is in place, but the actual mix
 * and feel are HUMAN sign-off on a real device (PH-P5-audio). No auto-eval.
 */
export type SfxName =
  | 'engine'
  | 'fire'
  | 'impact'
  | 'explosion'
  | 'pickup'
  | 'shield_block'
  | 'death'
  | 'ui_click'
  | 'countdown';

export interface VolumeSettings {
  master: number;
  sfx: number;
  music: number;
  ui: number;
}

const STORAGE_KEY = 'nitro.audio.volumes';
const DEFAULT_VOLUMES: VolumeSettings = { master: 0.8, sfx: 1, music: 0.5, ui: 0.8 };

export class AudioManager {
  readonly listener = new THREE.AudioListener();
  private buffers = new Map<SfxName, AudioBuffer>();
  private volumes: VolumeSettings;

  constructor() {
    this.volumes = loadVolumes();
    this.listener.setMasterVolume(this.volumes.master);
  }

  /** Attach the listener to the active camera so spatial SFX pan correctly. */
  attach(camera: THREE.Camera): void {
    camera.add(this.listener);
  }

  /** Register a decoded buffer for a sound name (loading is deferred to asset wiring). */
  registerBuffer(name: SfxName, buffer: AudioBuffer): void {
    this.buffers.set(name, buffer);
  }

  /** Play a sound — positional when `position` is given, else on the flat channel. */
  playSfx(name: SfxName, position?: THREE.Vector3, volume = 1): void {
    const buffer = this.buffers.get(name);
    if (!buffer) return; // no asset loaded yet (scaffold)
    const gain = this.volumes.sfx * volume;
    if (position) {
      const sound = new THREE.PositionalAudio(this.listener);
      sound.setBuffer(buffer);
      sound.setRefDistance(10);
      sound.setVolume(gain);
      sound.position.copy(position);
      sound.play();
    } else {
      const sound = new THREE.Audio(this.listener);
      sound.setBuffer(buffer);
      sound.setVolume(gain);
      sound.play();
    }
  }

  setVolumes(next: Partial<VolumeSettings>): void {
    this.volumes = { ...this.volumes, ...next };
    this.listener.setMasterVolume(this.volumes.master);
    saveVolumes(this.volumes);
  }

  getVolumes(): VolumeSettings {
    return { ...this.volumes };
  }
}

function loadVolumes(): VolumeSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return { ...DEFAULT_VOLUMES, ...JSON.parse(raw) };
  } catch {
    /* ignore */
  }
  return { ...DEFAULT_VOLUMES };
}

function saveVolumes(v: VolumeSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(v));
  } catch {
    /* ignore */
  }
}
