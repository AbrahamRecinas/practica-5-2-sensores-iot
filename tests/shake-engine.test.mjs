import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SHAKE_CONFIG,
  computeWorldUpInDeviceFrame,
  createInitialShakeState,
  evaluateShake,
  projectAccelerationToWorldZ,
} from "../js/shake-engine.js";

test("proyección al eje vertical del mundo en posturas plana, vertical, inclinada y lateral", () => {
  const upFlat = computeWorldUpInDeviceFrame(0, 0);
  assert.ok(Math.abs(upFlat.z - 1) < 1e-6);

  const upPortrait = computeWorldUpInDeviceFrame(90, 0);
  assert.ok(Math.abs(upPortrait.y - 1) < 1e-6);
  const projPortrait = projectAccelerationToWorldZ({ x: 0, y: 6.5, z: 0 }, { beta: 90, gamma: 0 });
  assert.ok(Math.abs(projPortrait.azWorld - 6.5) < 1e-5);

  const proj45 = projectAccelerationToWorldZ({ x: 0, y: 5, z: 5 }, { beta: 45, gamma: 0 });
  assert.ok(Math.abs(proj45.azWorld - Math.SQRT2 * 5) < 1e-4);

  const projSide = projectAccelerationToWorldZ({ x: 6.0, y: 0, z: 0 }, { beta: 0, gamma: -90 });
  assert.ok(Math.abs(projSide.azWorld - 6.0) < 1e-5);
});

test("disparo inmediato con un solo umbral arriba (5 · Alzar) y abajo (6 · Bajar) + cooldown contra frenado", () => {
  const orientation = { beta: 0, gamma: 0 };
  let state = createInitialShakeState();

  // 1. Un solo movimiento brusco arriba +3.4 m/s² en t=1000 -> dispara INMEDIATAMENTE 5 · Alzar pala
  let res = evaluateShake(
    { linearAccel: { x: 0, y: 0, z: 3.4 }, orientation, gravityReliable: true, timestampMs: 1000 },
    DEFAULT_SHAKE_CONFIG,
    state
  );
  assert.equal(res.detected, true);
  assert.equal(res.candidate.physicalCode, 5);
  assert.equal(res.candidate.direction, "UP");
  assert.equal(res.state.phase, "COOLDOWN");
  state = res.state;

  // 2. Frenado/rebote opuesto (-6.0 m/s²) durante cooldown (t=1150..1600) NO dispara segundo movimiento contrario
  res = evaluateShake(
    { linearAccel: { x: 0, y: 0, z: -6.0 }, orientation, gravityReliable: true, timestampMs: 1150 },
    DEFAULT_SHAKE_CONFIG,
    state
  );
  assert.equal(res.detected, false);
  assert.equal(res.state.phase, "COOLDOWN");
  state = res.state;

  res = evaluateShake(
    { linearAccel: { x: 0, y: 0, z: 5.5 }, orientation, gravityReliable: true, timestampMs: 1500 },
    DEFAULT_SHAKE_CONFIG,
    state
  );
  assert.equal(res.detected, false);
  state = res.state;

  // 3. Tras expirar cooldown (800 ms -> t=1900), un solo tirón abajo -3.2 m/s² dispara INMEDIATAMENTE 6 · Bajar pala
  res = evaluateShake(
    { linearAccel: { x: 0, y: 0, z: -3.2 }, orientation, gravityReliable: true, timestampMs: 1900 },
    DEFAULT_SHAKE_CONFIG,
    state
  );
  assert.equal(res.detected, true);
  assert.equal(res.candidate.physicalCode, 6);
  assert.equal(res.candidate.direction, "DOWN");
  assert.equal(res.state.phase, "COOLDOWN");
});

test("rechaza picos bajo umbral y sacudidas horizontales dominantes", () => {
  const orientation = { beta: 0, gamma: 0 };

  // Bajo umbral (2.2 < 3.0)
  let res = evaluateShake(
    { linearAccel: { x: 0, y: 0, z: 2.2 }, orientation, gravityReliable: true, timestampMs: 1000 },
    DEFAULT_SHAKE_CONFIG,
    createInitialShakeState()
  );
  assert.equal(res.detected, false);
  assert.equal(res.state.phase, "IDLE");

  // Sacudida horizontal dominante (x=12, z=3.5 -> |azWorld| < aHorizontal * 0.45)
  res = evaluateShake(
    { linearAccel: { x: 12, y: 0, z: 3.5 }, orientation, gravityReliable: true, timestampMs: 2000 },
    DEFAULT_SHAKE_CONFIG,
    createInitialShakeState()
  );
  assert.equal(res.detected, false);
  assert.equal(res.state.phase, "IDLE");
});

test("deshabilita detección si gravedad no es fiable, valores null o muestra atrasada", () => {
  const orientation = { beta: 0, gamma: 0 };

  let res = evaluateShake(
    { linearAccel: { x: 0, y: 0, z: 8.0 }, orientation, gravityReliable: false, timestampMs: 1000 },
    DEFAULT_SHAKE_CONFIG,
    createInitialShakeState()
  );
  assert.equal(res.detected, false);
  assert.equal(res.telemetry.enabled, false);
  assert.equal(res.telemetry.reason, "GRAVITY_UNRELIABLE");

  res = evaluateShake(
    { linearAccel: { x: 0, y: null, z: 8.0 }, orientation, gravityReliable: true, timestampMs: 1000 },
    DEFAULT_SHAKE_CONFIG,
    createInitialShakeState()
  );
  assert.equal(res.detected, false);
  assert.equal(res.telemetry.enabled, false);

  res = evaluateShake(
    { linearAccel: { x: 0, y: 0, z: 8.0 }, orientation, gravityReliable: true, timestampMs: 1000, stale: true },
    DEFAULT_SHAKE_CONFIG,
    createInitialShakeState()
  );
  assert.equal(res.detected, false);
  assert.equal(res.telemetry.reason, "SAMPLE_STALE");
});
