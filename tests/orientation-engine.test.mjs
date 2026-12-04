import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_ORIENTATION_CONFIG,
  createInitialOrientationState,
  createNeutralCalibration,
  evaluateOrientation,
  normalizeByScreenOrientation,
  normalizeCircularDeg,
} from "../js/orientation-engine.js";

const NO_SMOOTH = { ...DEFAULT_ORIENTATION_CONFIG, smoothingAlpha: 1.0 };

test("normalizeCircularDeg maneja el cruce 359°/0° en ambos sentidos", () => {
  assert.equal(normalizeCircularDeg(0), 0);
  assert.equal(normalizeCircularDeg(359 - 1), -2);
  assert.equal(normalizeCircularDeg(1 - 359), 2);
  assert.equal(normalizeCircularDeg(180), -180);
  assert.equal(normalizeCircularDeg(-181), 179);
});

test("postura neutral retorna 12 · Detener con isNeutral=true", () => {
  const cal = createNeutralCalibration({ alpha: 120, beta: 35, gamma: 0, screenAngle: 0 });
  assert.ok(cal);
  assert.equal(cal.verticalSignValid, true);

  const res = evaluateOrientation(
    { alpha: 122, beta: 37, gamma: -2, screenAngle: 0 },
    cal,
    NO_SMOOTH,
    createInitialOrientationState()
  );
  assert.equal(res.candidate.physicalCode, 12);
  assert.equal(res.candidate.isNeutral, true);
  assert.equal(res.candidate.isValid, true);
});

test("límites de zona muerta 10° tracción (beta/gamma) y 15° cabina (alpha)", () => {
  const cal = createNeutralCalibration({ alpha: 100, beta: 30, gamma: 0, screenAngle: 0 });

  // Beta adelante: Δβ = -9.9° -> neutral; Δβ = -10.1° -> 1 Avanzar
  let res = evaluateOrientation({ alpha: 100, beta: 20.1, gamma: 0, screenAngle: 0 }, cal, NO_SMOOTH);
  assert.equal(res.candidate.physicalCode, 12);

  res = evaluateOrientation({ alpha: 100, beta: 19.9, gamma: 0, screenAngle: 0 }, cal, NO_SMOOTH);
  assert.equal(res.candidate.physicalCode, 1);

  // Beta atrás: Δβ = +10.5° -> 2 Retroceder
  res = evaluateOrientation({ alpha: 100, beta: 40.5, gamma: 0, screenAngle: 0 }, cal, NO_SMOOTH);
  assert.equal(res.candidate.physicalCode, 2);

  // Gamma derecha: Δγ = +10.5° -> 7 Diagonal derecha; izquierda Δγ = -10.5° -> 8 Diagonal izquierda
  res = evaluateOrientation({ alpha: 100, beta: 30, gamma: 10.5, screenAngle: 0 }, cal, NO_SMOOTH);
  assert.equal(res.candidate.physicalCode, 7);

  res = evaluateOrientation({ alpha: 100, beta: 30, gamma: -10.5, screenAngle: 0 }, cal, NO_SMOOTH);
  assert.equal(res.candidate.physicalCode, 8);

  // Alpha cabina: Δα = 14° -> neutral; Δα = +16° -> 4 Girar izquierda; Δα = -16° -> 3 Girar derecha
  res = evaluateOrientation({ alpha: 114, beta: 30, gamma: 0, screenAngle: 0 }, cal, NO_SMOOTH);
  assert.equal(res.candidate.physicalCode, 12);

  res = evaluateOrientation({ alpha: 116, beta: 30, gamma: 0, screenAngle: 0 }, cal, NO_SMOOTH);
  assert.equal(res.candidate.physicalCode, 4);

  res = evaluateOrientation({ alpha: 84, beta: 30, gamma: 0, screenAngle: 0 }, cal, NO_SMOOTH);
  assert.equal(res.candidate.physicalCode, 3);
});

test("histéresis evita rebote en el límite de zona muerta", () => {
  const cal = createNeutralCalibration({ alpha: 0, beta: 30, gamma: 0, screenAngle: 0 });
  const cfg = { ...NO_SMOOTH, tractionDeadzoneDeg: 10, hysteresisDeg: 3 };

  // Entra con Δβ = -11° -> 1 Avanzar
  let res = evaluateOrientation({ alpha: 0, beta: 19, gamma: 0, screenAngle: 0 }, cal, cfg);
  assert.equal(res.candidate.physicalCode, 1);

  // Oscila a Δβ = -8° (entre 7° y 10°) -> debe mantenerse en 1 Avanzar por histéresis
  res = evaluateOrientation({ alpha: 0, beta: 22, gamma: 0, screenAngle: 0 }, cal, cfg, res.state);
  assert.equal(res.candidate.physicalCode, 1);

  // Sale por debajo de 7° (Δβ = -6.5°) -> vuelve a 12 Detener (neutral)
  res = evaluateOrientation({ alpha: 0, beta: 23.5, gamma: 0, screenAngle: 0 }, cal, cfg, res.state);
  assert.equal(res.candidate.physicalCode, 12);
  assert.equal(res.candidate.isNeutral, true);
});

test("filtrado EMA atenúa ruido puntual sin disparar falsos positivos", () => {
  const cal = createNeutralCalibration({ alpha: 0, beta: 30, gamma: 0, screenAngle: 0 });
  const cfg = { ...DEFAULT_ORIENTATION_CONFIG, smoothingAlpha: 0.35, tractionDeadzoneDeg: 10 };

  let state = createInitialOrientationState();
  // Arranque estable en neutral
  let res = evaluateOrientation({ alpha: 0, beta: 30, gamma: 0, screenAngle: 0 }, cal, cfg, state);
  state = res.state;

  // Pico aislado de ruido de -15°: con alpha=0.35 filtrado queda en -5.25° (< 10°)
  res = evaluateOrientation({ alpha: 0, beta: 15, gamma: 0, screenAngle: 0 }, cal, cfg, state);
  assert.equal(res.candidate.physicalCode, 12);
  assert.ok(Math.abs(res.telemetry.filtered.beta) < 10);
});

test("cruce circular 359°/0° de alpha en ambos sentidos sin saltos", () => {
  const calNearZero = createNeutralCalibration({ alpha: 355, beta: 30, gamma: 0, screenAngle: 0 });
  let state = createInitialOrientationState();

  // Gira antihorario pasando por 359° -> 12° (Δα = +17° -> 4 Girar izquierda)
  let res = evaluateOrientation({ alpha: 12, beta: 30, gamma: 0, screenAngle: 0 }, calNearZero, NO_SMOOTH, state);
  assert.equal(res.candidate.physicalCode, 4);
  assert.equal(Math.round(res.telemetry.delta.alpha), 17);

  // Desde calibración en alpha0 = 5°, gira horario a 348° (Δα = -17° -> 3 Girar derecha)
  const calAt5 = createNeutralCalibration({ alpha: 5, beta: 30, gamma: 0, screenAngle: 0 });
  res = evaluateOrientation({ alpha: 348, beta: 30, gamma: 0, screenAngle: 0 }, calAt5, NO_SMOOTH);
  assert.equal(res.candidate.physicalCode, 3);
  assert.equal(Math.round(res.telemetry.delta.alpha), -17);
});

test("normalización consistente ante cambios de orientación de pantalla (0°, 90°, 180°, 270°)", () => {
  assert.deepEqual(normalizeByScreenOrientation({ alpha: 10, beta: 20, gamma: 5 }, 0), {
    alpha: 10,
    beta: 20,
    gamma: 5,
    screenAngle: 0,
  });
  assert.deepEqual(normalizeByScreenOrientation({ alpha: 10, beta: 20, gamma: 5 }, 90), {
    alpha: 10,
    beta: -5,
    gamma: 20,
    screenAngle: 90,
  });
  assert.deepEqual(normalizeByScreenOrientation({ alpha: 10, beta: 20, gamma: 5 }, 180), {
    alpha: 10,
    beta: -20,
    gamma: -5,
    screenAngle: 180,
  });
  assert.deepEqual(normalizeByScreenOrientation({ alpha: 10, beta: 20, gamma: 5 }, 270), {
    alpha: 10,
    beta: 5,
    gamma: -20,
    screenAngle: 270,
  });
});

test("conflicto simultáneo entre ejes retorna 12 · Detener con conflict=true", () => {
  const cal = createNeutralCalibration({ alpha: 0, beta: 30, gamma: 0, screenAngle: 0 });
  const res = evaluateOrientation(
    { alpha: 0, beta: 15, gamma: 15, screenAngle: 0 }, // Δβ=-15°, Δγ=+15°
    cal,
    NO_SMOOTH
  );
  assert.equal(res.candidate.physicalCode, 12);
  assert.equal(res.candidate.conflict, true);
  assert.equal(res.candidate.reason, "AXIS_CONFLICT");
});

test("valores null/NaN y muestras atrasadas (stale) retornan 12 · Detener inválido", () => {
  const cal = createNeutralCalibration({ alpha: 0, beta: 30, gamma: 0, screenAngle: 0 });

  let res = evaluateOrientation({ alpha: null, beta: 30, gamma: 0, screenAngle: 0 }, cal, NO_SMOOTH);
  assert.equal(res.candidate.physicalCode, 12);
  assert.equal(res.candidate.isValid, false);

  res = evaluateOrientation({ alpha: 0, beta: NaN, gamma: 0, screenAngle: 0 }, cal, NO_SMOOTH);
  assert.equal(res.candidate.physicalCode, 12);
  assert.equal(res.candidate.isValid, false);

  res = evaluateOrientation({ alpha: 0, beta: 10, gamma: 0, screenAngle: 0, stale: true }, cal, NO_SMOOTH);
  assert.equal(res.candidate.physicalCode, 12);
  assert.equal(res.candidate.isValid, false);
  assert.equal(res.candidate.reason, "SAMPLE_STALE");
});

test("inversión rápida de ejes Pitch (beta) y Roll (gamma)", () => {
  const cal = createNeutralCalibration({ alpha: 0, beta: 30, gamma: 0, screenAngle: 0 });
  const cfgInv = { ...NO_SMOOTH, invertBeta: true, invertGamma: true };

  // Con invertBeta=true, inclinar adelante (beta=15, Δβ=-15°) se invierte a +15° -> 2 Retroceder
  let res = evaluateOrientation({ alpha: 0, beta: 15, gamma: 0, screenAngle: 0 }, cal, cfgInv);
  assert.equal(res.candidate.physicalCode, 2);

  // Con invertGamma=true, inclinar derecha (gamma=+15°) se invierte a -15° -> 8 Diagonal izquierda
  res = evaluateOrientation({ alpha: 0, beta: 30, gamma: 15, screenAngle: 0 }, cal, cfgInv);
  assert.equal(res.candidate.physicalCode, 8);
});
