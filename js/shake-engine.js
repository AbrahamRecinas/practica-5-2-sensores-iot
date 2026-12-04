/**
 * Motor puro de detección de sacudida vertical por umbral único en eje Z del mundo.
 * Con un solo movimiento brusco hacia arriba o hacia abajo (>= thresholdMs2),
 * dispara inmediatamente 5 (Alzar pala) o 6 (Bajar pala) y entra en cooldown (800 ms)
 * para que el frenado/retorno en sentido opuesto nunca dispare un segundo comando contrario.
 * Cero dependencias de DOM, navegador o red.
 */

export const DEFAULT_SHAKE_CONFIG = Object.freeze({
  thresholdMs2: 2.5,
  cooldownMs: 700,
  pulseMs: 0,
  minVerticalRatio: 0.35,
});

const DEG_TO_RAD = Math.PI / 180;

function mergeConfig(config) {
  return { ...DEFAULT_SHAKE_CONFIG, ...(config || {}) };
}

function isFiniteNum(v) {
  return v !== null && v !== undefined && typeof v !== "boolean" && Number.isFinite(Number(v));
}

function isValidVector3(vec) {
  return vec && isFiniteNum(vec.x) && isFiniteNum(vec.y) && isFiniteNum(vec.z);
}

/**
 * Calcula el vector unitario "arriba del mundo" (eje Z global) expresado en el
 * sistema de coordenadas del dispositivo usando la convención W3C Z-X'-Y'':
 * up_device = (-cos(beta)*sin(gamma), sin(beta), cos(beta)*cos(gamma)).
 */
export function computeWorldUpInDeviceFrame(betaDeg, gammaDeg) {
  const b = Number(betaDeg) * DEG_TO_RAD;
  const g = Number(gammaDeg) * DEG_TO_RAD;
  const cosB = Math.cos(b);
  const sinB = Math.sin(b);
  const cosG = Math.cos(g);
  const sinG = Math.sin(g);

  return {
    x: -cosB * sinG,
    y: sinB,
    z: cosB * cosG,
  };
}

/**
 * Proyecta la aceleración lineal del dispositivo al eje vertical del mundo.
 */
export function projectAccelerationToWorldZ(linearAccel, orientation) {
  if (
    !isValidVector3(linearAccel) ||
    !orientation ||
    !isFiniteNum(orientation.beta) ||
    !isFiniteNum(orientation.gamma)
  ) {
    return null;
  }

  const ax = Number(linearAccel.x);
  const ay = Number(linearAccel.y);
  const az = Number(linearAccel.z);

  const up = computeWorldUpInDeviceFrame(orientation.beta, orientation.gamma);
  const azWorld = ax * up.x + ay * up.y + az * up.z;
  const magnitude = Math.hypot(ax, ay, az);
  const aHorizontal = Math.sqrt(Math.max(0, magnitude * magnitude - azWorld * azWorld));

  return {
    azWorld,
    aHorizontal,
    magnitude,
    worldUp: up,
  };
}

export function createInitialShakeState() {
  return {
    phase: "IDLE", // "IDLE" | "COOLDOWN"
    cooldownUntilMs: 0,
    lastPeakMs2: 0,
  };
}

function buildIdleResult(state, reason, telemetryPatch = {}) {
  return {
    state,
    detected: false,
    candidate: null,
    telemetry: {
      enabled: telemetryPatch.enabled !== false,
      phase: telemetryPatch.phase ?? state.phase,
      azWorld: telemetryPatch.azWorld ?? 0,
      aHorizontal: telemetryPatch.aHorizontal ?? 0,
      magnitude: telemetryPatch.magnitude ?? 0,
      reason,
    },
  };
}

/**
 * Evalúa una muestra de aceleración lineal + orientación.
 * En cuanto |azWorld| >= thresholdMs2 con dominancia vertical, dispara inmediatamente
 * 5 · Alzar pala (azWorld > 0) o 6 · Bajar pala (azWorld < 0) y bloquea durante cooldownMs
 * para ignorar el frenado opuesto posterior.
 */
export function evaluateShake(sample, config = {}, prevState = null) {
  const cfg = mergeConfig(config);
  const state = prevState
    ? { ...prevState }
    : createInitialShakeState();

  if (!sample || sample.stale === true) {
    const reset = createInitialShakeState();
    return buildIdleResult(reset, "SAMPLE_STALE", { enabled: false, phase: "DISABLED" });
  }

  if (sample.gravityReliable === false) {
    const reset = createInitialShakeState();
    return buildIdleResult(reset, "GRAVITY_UNRELIABLE", { enabled: false, phase: "DISABLED" });
  }

  if (!isFiniteNum(sample.timestampMs)) {
    const reset = createInitialShakeState();
    return buildIdleResult(reset, "INVALID_TIMESTAMP", { enabled: false, phase: "DISABLED" });
  }

  const projection = projectAccelerationToWorldZ(sample.linearAccel, sample.orientation);
  if (!projection) {
    const reset = createInitialShakeState();
    return buildIdleResult(reset, "INVALID_ACCEL_OR_ORIENTATION", { enabled: false, phase: "DISABLED" });
  }

  const nowMs = Number(sample.timestampMs);
  const { azWorld, aHorizontal, magnitude } = projection;
  const threshold = Math.max(0.5, Number(cfg.thresholdMs2) || 3.0);
  const cooldownMs = Math.max(100, Number(cfg.cooldownMs) || 800);
  const rawPulse = cfg.pulseMs !== undefined && cfg.pulseMs !== null ? Number(cfg.pulseMs) : 0;
  const pulseMs = Number.isFinite(rawPulse) && rawPulse > 0 ? rawPulse : 0;
  const minVerticalRatio = Math.max(0, Number(cfg.minVerticalRatio) ?? 0.45);

  if (state.phase === "COOLDOWN") {
    if (nowMs < state.cooldownUntilMs) {
      return buildIdleResult(state, "COOLDOWN_ACTIVE", {
        enabled: true,
        phase: "COOLDOWN",
        azWorld,
        aHorizontal,
        magnitude,
      });
    }
    state.phase = "IDLE";
    state.cooldownUntilMs = 0;
  }

  const isVerticalDominant = Math.abs(azWorld) >= aHorizontal * minVerticalRatio;
  if (Math.abs(azWorld) >= threshold && isVerticalDominant) {
    const isUp = azWorld > 0;
    state.phase = "COOLDOWN";
    state.cooldownUntilMs = nowMs + cooldownMs;
    state.lastPeakMs2 = azWorld;

    return {
      state,
      detected: true,
      candidate: {
        physicalCode: isUp ? 5 : 6,
        direction: isUp ? "UP" : "DOWN",
        label: isUp ? "Alzar pala" : "Bajar pala",
        pulseMs,
        peakMs2: azWorld,
        source: "shake",
      },
      telemetry: {
        enabled: true,
        phase: "COOLDOWN",
        azWorld,
        aHorizontal,
        magnitude,
        reason: isUp ? "SHAKE_UP_CONFIRMED" : "SHAKE_DOWN_CONFIRMED",
      },
    };
  }

  return buildIdleResult(state, "IDLE", {
    enabled: true,
    phase: "IDLE",
    azWorld,
    aHorizontal,
    magnitude,
  });
}
