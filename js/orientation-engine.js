/**
 * Motor puro de orientación e inclinación para la Grúa RC IoT (MOD-GRUA-12F).
 * Cero dependencias de DOM, navegador o red. Todas sus funciones son puras y deterministas.
 */

export const DEFAULT_ORIENTATION_CONFIG = Object.freeze({
  tractionDeadzoneDeg: 10,
  cabinDeadzoneDeg: 15,
  hysteresisDeg: 3,
  smoothingAlpha: 0.35,
  dominanceRatio: 1.5,
  gimbalWarningBetaDeg: 75,
  invertAlpha: false,
  invertBeta: false,
  invertGamma: false,
});

const STOP_CODE = 12;

const COMMAND_LABELS = Object.freeze({
  1: "Avanzar",
  2: "Retroceder",
  3: "Girar derecha",
  4: "Girar izquierda",
  7: "Diagonal derecha",
  8: "Diagonal izquierda",
  12: "Detener",
});

function mergeConfig(config) {
  return { ...DEFAULT_ORIENTATION_CONFIG, ...(config || {}) };
}

function isFiniteAngle(value) {
  return value !== null && value !== undefined && typeof value !== "boolean" && Number.isFinite(Number(value));
}

/**
 * Normaliza cualquier ángulo en grados al rango circular [-180, 180].
 * Maneja el cruce 359° / 0° sin discontinuidades.
 */
export function normalizeCircularDeg(deg) {
  const num = Number(deg);
  if (!Number.isFinite(num)) return 0;
  let wrapped = ((num + 180) % 360 + 360) % 360 - 180;
  if (Object.is(wrapped, -0)) wrapped = 0;
  return wrapped;
}

/**
 * Normaliza los ángulos (alpha, beta, gamma) respecto a la orientación actual de pantalla
 * para mantener consistente "adelante/atrás" y "izquierda/derecha" en 0°, 90°, 180° y 270°.
 */
export function normalizeByScreenOrientation(raw, screenAngle = 0) {
  if (!raw || !isFiniteAngle(raw.alpha) || !isFiniteAngle(raw.beta) || !isFiniteAngle(raw.gamma)) {
    return null;
  }

  const alpha = Number(raw.alpha);
  const beta = Number(raw.beta);
  const gamma = Number(raw.gamma);
  const normalizedScreen = ((Math.round(Number(screenAngle || 0) / 90) * 90) % 360 + 360) % 360;

  let normBeta = beta;
  let normGamma = gamma;

  switch (normalizedScreen) {
    case 90:
      normBeta = -gamma;
      normGamma = beta;
      break;
    case 180:
      normBeta = -beta;
      normGamma = -gamma;
      break;
    case 270:
      normBeta = gamma;
      normGamma = -beta;
      break;
    case 0:
    default:
      normBeta = beta;
      normGamma = gamma;
      break;
  }

  return {
    alpha,
    beta: normBeta,
    gamma: normGamma,
    screenAngle: normalizedScreen,
  };
}

/**
 * Captura la postura neutral cómoda del teléfono (alpha0, beta0, gamma0)
 * normalizada por orientación de pantalla y validando postura vertical.
 */
export function createNeutralCalibration(sample, config = {}) {
  const cfg = mergeConfig(config);
  if (!sample || sample.stale) {
    return null;
  }

  const norm = normalizeByScreenOrientation(sample, sample.screenAngle ?? 0);
  if (!norm) {
    return null;
  }

  const verticalSignValid = Math.abs(norm.beta) <= 90 && Math.abs(norm.gamma) <= 90;
  return {
    alpha0: norm.alpha,
    beta0: norm.beta,
    gamma0: norm.gamma,
    screenAngle: norm.screenAngle,
    verticalSignValid,
    gimbalWarning: Math.abs(norm.beta) > cfg.gimbalWarningBetaDeg,
    capturedAtMs: Number.isFinite(sample.timestampMs) ? sample.timestampMs : Date.now(),
  };
}

export function createInitialOrientationState() {
  return {
    filtered: {
      alpha: 0,
      beta: 0,
      gamma: 0,
    },
    hasFiltered: false,
    activeAxis: null,
    activeCode: STOP_CODE,
  };
}

function buildStopResult(state, reason, telemetryPatch = {}) {
  return {
    state,
    candidate: {
      physicalCode: STOP_CODE,
      action: "stop",
      label: COMMAND_LABELS[STOP_CODE],
      source: "orientation",
      isNeutral: telemetryPatch.isNeutral === true,
      isValid: telemetryPatch.isValid === true,
      conflict: telemetryPatch.conflict === true,
      reason,
    },
    telemetry: {
      raw: telemetryPatch.raw ?? null,
      normalized: telemetryPatch.normalized ?? null,
      delta: telemetryPatch.delta ?? null,
      filtered: state.filtered,
      activeAxis: null,
      screenAngle: telemetryPatch.screenAngle ?? 0,
      gimbalWarning: Boolean(telemetryPatch.gimbalWarning),
    },
  };
}

/**
 * Evalúa una muestra de orientación frente a la calibración neutral y estado previo.
 * Devuelve estado actualizado, candidato de comando (o 12 · Detener) y telemetría.
 */
export function evaluateOrientation(sample, calibration, config = {}, prevState = null) {
  const cfg = mergeConfig(config);
  const state = prevState
    ? {
        filtered: { ...prevState.filtered },
        hasFiltered: Boolean(prevState.hasFiltered),
        activeAxis: prevState.activeAxis ?? null,
        activeCode: prevState.activeCode ?? STOP_CODE,
      }
    : createInitialOrientationState();

  if (!sample || sample.stale === true) {
    const reset = createInitialOrientationState();
    return buildStopResult(reset, "SAMPLE_STALE", { isValid: false, isNeutral: false });
  }

  const normalized = normalizeByScreenOrientation(sample, sample.screenAngle ?? 0);
  if (!normalized) {
    const reset = createInitialOrientationState();
    return buildStopResult(reset, "INVALID_SAMPLE", { isValid: false, isNeutral: false });
  }

  if (
    !calibration ||
    !isFiniteAngle(calibration.alpha0) ||
    !isFiniteAngle(calibration.beta0) ||
    !isFiniteAngle(calibration.gamma0)
  ) {
    return buildStopResult(state, "NOT_CALIBRATED", {
      isValid: true,
      isNeutral: false,
      raw: { alpha: sample.alpha, beta: sample.beta, gamma: sample.gamma },
      normalized,
      screenAngle: normalized.screenAngle,
    });
  }

  const rawDeltaAlpha = normalizeCircularDeg(normalized.alpha - calibration.alpha0) * (cfg.invertAlpha ? -1 : 1);
  const rawDeltaBeta = (normalized.beta - calibration.beta0) * (cfg.invertBeta ? -1 : 1);
  const rawDeltaGamma = (normalized.gamma - calibration.gamma0) * (cfg.invertGamma ? -1 : 1);

  const delta = {
    alpha: rawDeltaAlpha,
    beta: rawDeltaBeta,
    gamma: rawDeltaGamma,
  };

  const smooth = Math.min(Math.max(Number(cfg.smoothingAlpha) || 0.35, 0.05), 1);

  if (!state.hasFiltered) {
    state.filtered = { ...delta };
    state.hasFiltered = true;
  } else {
    state.filtered = {
      alpha: normalizeCircularDeg(
        state.filtered.alpha + smooth * normalizeCircularDeg(delta.alpha - state.filtered.alpha)
      ),
      beta: state.filtered.beta + smooth * (delta.beta - state.filtered.beta),
      gamma: state.filtered.gamma + smooth * (delta.gamma - state.filtered.gamma),
    };
  }

  const gimbalWarning = Math.abs(normalized.beta) > cfg.gimbalWarningBetaDeg;

  const tractionEnter = Math.max(1, Number(cfg.tractionDeadzoneDeg) || 10);
  const cabinEnter = Math.max(1, Number(cfg.cabinDeadzoneDeg) || 15);
  const hyst = Math.max(0, Number(cfg.hysteresisDeg) || 0);

  const axisSpecs = [
    {
      axis: "beta",
      value: state.filtered.beta,
      enterThreshold: tractionEnter,
      exitThreshold: Math.max(1, tractionEnter - hyst),
    },
    {
      axis: "gamma",
      value: state.filtered.gamma,
      enterThreshold: tractionEnter,
      exitThreshold: Math.max(1, tractionEnter - hyst),
    },
    {
      axis: "alpha",
      value: state.filtered.alpha,
      enterThreshold: cabinEnter,
      exitThreshold: Math.max(1, cabinEnter - hyst),
    },
  ];

  // Evaluar ejes que superan umbral de entrada (para detectar conflictos)
  const enteringAxes = axisSpecs
    .filter((item) => Math.abs(item.value) >= item.enterThreshold)
    .map((item) => ({
      ...item,
      normalizedMag: Math.abs(item.value) / item.enterThreshold,
    }))
    .sort((a, b) => b.normalizedMag - a.normalizedMag);

  if (enteringAxes.length >= 2) {
    const primary = enteringAxes[0];
    const secondary = enteringAxes[1];
    if (primary.normalizedMag < secondary.normalizedMag * (Number(cfg.dominanceRatio) || 1.5)) {
      state.activeAxis = null;
      state.activeCode = STOP_CODE;
      return buildStopResult(state, "AXIS_CONFLICT", {
        isValid: true,
        isNeutral: false,
        conflict: true,
        raw: { alpha: sample.alpha, beta: sample.beta, gamma: sample.gamma },
        normalized,
        delta,
        screenAngle: normalized.screenAngle,
        gimbalWarning,
      });
    }
  }

  // Evaluar ejes activos respetando histéresis del eje actualmente enganchado
  const activeCandidates = axisSpecs
    .filter((item) => {
      const threshold = state.activeAxis === item.axis ? item.exitThreshold : item.enterThreshold;
      return Math.abs(item.value) >= threshold;
    })
    .map((item) => ({
      ...item,
      normalizedMag: Math.abs(item.value) / item.enterThreshold,
    }))
    .sort((a, b) => b.normalizedMag - a.normalizedMag);

  if (activeCandidates.length === 0) {
    state.activeAxis = null;
    state.activeCode = STOP_CODE;
    return buildStopResult(state, "NEUTRAL", {
      isValid: true,
      isNeutral: true,
      conflict: false,
      raw: { alpha: sample.alpha, beta: sample.beta, gamma: sample.gamma },
      normalized,
      delta,
      screenAngle: normalized.screenAngle,
      gimbalWarning,
    });
  }

  // Si había un eje activo dentro de su zona de histéresis y ningún otro supera enterThreshold, conservarlo
  let chosen = activeCandidates[0];
  if (state.activeAxis && enteringAxes.length === 0) {
    const kept = activeCandidates.find((c) => c.axis === state.activeAxis);
    if (kept) chosen = kept;
  }

  let physicalCode = STOP_CODE;
  let action = "stop";

  if (chosen.axis === "beta") {
    if (chosen.value < 0) {
      physicalCode = 1; // Avanzar
      action = "forward";
    } else {
      physicalCode = 2; // Retroceder
      action = "backward";
    }
  } else if (chosen.axis === "gamma") {
    if (chosen.value > 0) {
      physicalCode = 7; // Diagonal derecha (giro/tracción derecha)
      action = "trackRight";
    } else {
      physicalCode = 8; // Diagonal izquierda (giro/tracción izquierda)
      action = "trackLeft";
    }
  } else if (chosen.axis === "alpha") {
    if (chosen.value < 0) {
      physicalCode = 3; // Girar derecha (rotación horaria)
      action = "cabinRight";
    } else {
      physicalCode = 4; // Girar izquierda (rotación antihoraria)
      action = "cabinLeft";
    }
  }

  state.activeAxis = chosen.axis;
  state.activeCode = physicalCode;

  return {
    state,
    candidate: {
      physicalCode,
      action,
      label: COMMAND_LABELS[physicalCode] || `Comando ${physicalCode}`,
      source: "orientation",
      isNeutral: false,
      isValid: true,
      conflict: false,
      reason: "ACTIVE",
    },
    telemetry: {
      raw: { alpha: sample.alpha, beta: sample.beta, gamma: sample.gamma },
      normalized,
      delta,
      filtered: { ...state.filtered },
      activeAxis: chosen.axis,
      screenAngle: normalized.screenAngle,
      gimbalWarning,
    },
  };
}
