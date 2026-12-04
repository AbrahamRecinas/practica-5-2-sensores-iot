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
  // Plana (0°, 0°): +Z dispositivo = +Z mundo
  const upFlat = computeWorldUpInDeviceFrame(0, 0);
  assert.ok(Math.abs(upFlat.z - 1) < 1e-6);

  // Vertical retrato (90°, 0°): +Y dispositivo = +Z mundo
  const upPortrait = computeWorldUpInDeviceFrame(90, 0);
  assert.ok(Math.abs(upPortrait.y - 1) < 1e-6);
  const projPortrait = projectAccelerationToWorldZ({ x: 0, y: 6.5, z: 0 }, { beta: 90, gamma: 0 });
  assert.ok(Math.abs(projPortrait.azWorld - 6.5) < 1e-5);

  // Inclinada 45°: 0.707*ay + 0.707*az
  const proj45 = projectAccelerationToWorldZ({ x: 0, y: 5, z: 5 }, { beta: 45, gamma: 0 });
  assert.ok(Math.abs(proj45.azWorld - Math.SQRT2 * 5) < 1e-4);

  // Lateral izquierda (beta=0, gamma=-90): +X dispositivo = +Z mundo
  const projSide = projectAccelerationToWorldZ({ x: 6.0, y: 0, z: 0 }, { beta: 0, gamma: -90 });
  assert.ok(Math.abs(projSide.azWorld - 6.0) < 1e-5);
});

test("sacudida vertical arriba (5 · Alzar pala) y abajo (6 · Bajar pala) en dos fases con cooldown", () => {
  const orientation = { beta: 0, gamma: 0 };
  let state = createInitialShakeState();

  // 1. Impulso suave arriba +3.8 m/s² en t=1000
  let res = evaluateShake(
    { linearAccel: { x: 0, y: 0, z: 3.8 }, orientation, gravityReliable: true, timestampMs: 1000 },
    DEFAULT_SHAKE_CONFIG,
    state
  );
  assert.equal(res.detected, false);
  assert.equal(res.state.phase, "IMPULSE");
  state = res.state;

  // 2. Frenado opuesto -1.5 m/s² en t=1150 (150 ms dentro de 60-450 ms) -> dispara 5 · Alzar pala
  res = evaluateShake(
    { linearAccel: { x: 0, y: 0, z: -1.5 }, orientation, gravityReliable: true, timestampMs: 1150 },
    DEFAULT_SHAKE_CONFIG,
    state
  );
  assert.equal(res.detected, true);
  assert.equal(res.candidate.physicalCode, 5);
  assert.equal(res.candidate.direction, "UP");
  assert.equal(res.state.phase, "COOLDOWN");
  state = res.state;

  // 3. Frenado/rebote continuo durante cooldown (t=1300..1500) NO debe disparar segundo movimiento contrario
  res = evaluateShake(
    { linearAccel: { x: 0, y: 0, z: -5.0 }, orientation, gravityReliable: true, timestampMs: 1300 },
    DEFAULT_SHAKE_CONFIG,
    state
  );
  assert.equal(res.detected, false);
  assert.equal(res.state.phase, "COOLDOWN");
  state = res.state;

  res = evaluateShake(
    { linearAccel: { x: 0, y: 0, z: 5.0 }, orientation, gravityReliable: true, timestampMs: 1450 },
    DEFAULT_SHAKE_CONFIG,
    state
  );
  assert.equal(res.detected, false);
  state = res.state;

  // 4. Tras finalizar cooldown (t >= 1950), sacudida suave hacia abajo dispara 6 · Bajar pala
  res = evaluateShake(
    { linearAccel: { x: 0, y: 0, z: -3.6 }, orientation, gravityReliable: true, timestampMs: 2000 },
    DEFAULT_SHAKE_CONFIG,
    state
  );
  assert.equal(res.state.phase, "IMPULSE");
  state = res.state;

  res = evaluateShake(
    { linearAccel: { x: 0, y: 0, z: 1.5 }, orientation, gravityReliable: true, timestampMs: 2200 },
    DEFAULT_SHAKE_CONFIG,
    state
  );
  assert.equal(res.detected, true);
  assert.equal(res.candidate.physicalCode, 6);
  assert.equal(res.candidate.direction, "DOWN");
});

test("rechaza pulsos fuera de ventana (<60 ms o >450 ms) y sacudidas horizontales", () => {
  const orientation = { beta: 0, gamma: 0 };

  // Pulso demasiado corto (<60 ms)
  let state = createInitialShakeState();
  let res = evaluateShake(
    { linearAccel: { x: 0, y: 0, z: 4.5 }, orientation, gravityReliable: true, timestampMs: 1000 },
    DEFAULT_SHAKE_CONFIG,
    state
  );
  res = evaluateShake(
    { linearAccel: { x: 0, y: 0, z: -3.0 }, orientation, gravityReliable: true, timestampMs: 1030 },
    DEFAULT_SHAKE_CONFIG,
    res.state
  );
  assert.equal(res.detected, false);
  assert.equal(res.telemetry.reason, "WINDOW_TOO_SHORT");

  // Pulso expirado (>450 ms)
  res = evaluateShake(
    { linearAccel: { x: 0, y: 0, z: 4.5 }, orientation, gravityReliable: true, timestampMs: 2000 },
    DEFAULT_SHAKE_CONFIG,
    createInitialShakeState()
  );
  res = evaluateShake(
    { linearAccel: { x: 0, y: 0, z: -3.0 }, orientation, gravityReliable: true, timestampMs: 2550 },
    DEFAULT_SHAKE_CONFIG,
    res.state
  );
  assert.equal(res.detected, false);

  // Sacudida horizontal dominante (x=12, z=3.5 -> azWorld no domina sobre aHorizontal)
  res = evaluateShake(
    { linearAccel: { x: 12, y: 0, z: 3.5 }, orientation, gravityReliable: true, timestampMs: 3000 },
    DEFAULT_SHAKE_CONFIG,
    createInitialShakeState()
  );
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
