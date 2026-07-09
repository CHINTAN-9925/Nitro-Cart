// Arcade kart physics constants. Tuned for feel, not realism.
export const KART_PHYSICS = {
  maxSpeed: 15, // units/sec
  acceleration: 25, // units/sec^2
  braking: 40, // units/sec^2
  friction: 8, // passive deceleration factor
  turnSpeed: 3.5, // radians/sec at full lock (low speed)
  turnSpeedAtMaxVel: 1.8, // reduced turning at high speed
  mass: 50, // kg
  boostMultiplier: 1.6,
  boostDuration: 3000, // ms
  colliderHalfExtents: { x: 0.6, y: 0.4, z: 0.9 },
  linearDamping: 0.0, // velocity-driven model handles friction manually
  angularDamping: 4.0, // keeps the kart from spinning after impacts
  reverseFactor: 0.45, // reverse is slower than forward
} as const;
