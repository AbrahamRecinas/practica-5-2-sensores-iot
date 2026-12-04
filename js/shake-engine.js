/**
 * Motor puro de detección de sacudida vertical en 2 fases (impulso + frenado opuesto)
 * proyectado al eje vertical del mundo (Z mundo) usando la orientación actual del teléfono.
 * Cero dependencias de DOM, navegador o red.
 */

export const DEFAULT_SHAKE_CONFIG = Object.freeze({
  thresholdMs2: 5.0,
  brakeThresholdRatio: 0.55,
  minWindowMs: 100,
  maxWindowMs: 300,
  cooldownMs: 800,
  pulseMs: 500,
  minVerticalRatio: 0.75,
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
    phase: "IDLE", // "IDLE" | "IMPULSE" | "COOLDOWN"
    direction: 0, // +1 arriba, -1 abajo
    impulseStartMs: 0,
    peakMs2: 0,
    cooldownUntilMs: 0,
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
 * Evalúa una muestra de aceleración lineal + orientación para detectar sacudida vertical
 * en dos fases (impulso inicial >= umbral y frenado en sentido opuesto en 100–300 ms).
 * Entra en bloqueo/cooldown (800 ms) tras confirmar para impedir doble disparo en el retorno.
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
  const threshold = Math.max(0.5, Number(cfg.thresholdMs2) || 5.0);
  const brakeThreshold = threshold * Math.min(Math.max(Number(cfg.brakeThresholdRatio) || 0.55, 0.2), 1.0);
  const minWindow = Math.max(20, Number(cfg.minWindowMs) || 100);
  const maxWindow = Math.max(minWindow, Number(cfg.maxWindowMs) || 300);
  const cooldownMs = Math.max(100, Number(cfg.cooldownMs) || 800);
  const pulseMs = Math.max(100, Number(cfg.pulseMs) || 500);
  const minVerticalRatio = Math.max(0, Number(cfg.minVerticalRatio) ?? 0.75);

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
    state.direction = 0;
    state.impulseStartMs = 0;
    state.peakMs2 = 0;
    state.cooldownUntilMs = 0;
  }

  if (state.phase === "IMPULSE") {
    const dt = nowMs - state.impulseStartMs;
    if (dt < 0 || dt > maxWindow) {
      state.phase = "IDLE";
      state.direction = 0;
      state.impulseStartMs = 0;
      state.peakMs2 = 0;
    } else if (Math.sign(azWorld) === state.direction) {
      if (Math.abs(azWorld) > Math.abs(state.peakMs2)) {
        state.peakMs2 = azWorld;
      }
      return buildIdleResult(state, "IMPULSE_TRACKING", {
        enabled: true,
        phase: "IMPULSE",
        azWorld,
        aHorizontal,
        magnitude,
      });
    } else if (Math.sign(azWorld) === -state.direction && Math.abs(azWorld) >= brakeThreshold) {
      if (dt >= minWindow && dt <= maxWindow) {
        const direction = state.direction;
        const peakMs2 = state.peakMs2;

        state.phase = "COOLDOWN";
        state.direction = 0;
        state.impulseStartMs = 0;
        state.peakMs2 = 0;
        state.cooldownUntilMs = nowMs + cooldownMs;

        const isUp = direction > 0;
        return {
          state,
          detected: true,
          candidate: {
            physicalCode: isUp ? 5 : 6,
            direction: isUp ? "UP" : "DOWN",
            label: isUp ? "Alzar pala" : "Bajar pala",
            pulseMs,
            peakMs2,
            brakeMs2: azWorld,
            elapsedMs: dt,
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

      // Frenado demasiado rápido (< minWindowMs): rechazar rebote/ruido sin disparar
      state.phase = "IDLE";
      state.direction = 0;
      state.impulseStartMs = 0;
      state.peakMs2 = 0;
      return buildIdleResult(state, "WINDOW_TOO_SHORT", {
        enabled: true,
        phase: "IDLE",
        azWorld,
        aHorizontal,
        magnitude,
      });
    } else {
      return buildIdleResult(state, "IMPULSE_WAITING_BRAKE", {
        enabled: true,
        phase: "IMPULSE",
        azWorld,
        aHorizontal,
        magnitude,
      });
    }
  }

  // Fase IDLE: buscar impulso vertical claro dominando sobre componentes horizontales
  const isVerticalDominant = Math.abs(azWorld) >= aHorizontal * minVerticalRatio;
  if (Math.abs(azWorld) >= threshold && isVerticalDominant) {
    state.phase = "IMPULSE";
    state.direction = Math.sign(azWorld);
    state.impulseStartMs = nowMs;
    state.peakMs2 = azWorld;
    return buildIdleResult(state, "IMPULSE_STARTED", {
      enabled: true,
      phase: "IMPULSE",
      azWorld,
      aHorizontal,
      magnitude,
    });
  }

  return buildIdleResult(state, "IDLE", {
    enabled: true,
    phase: "IDLE",
    azWorld,
    aHorizontal,
    magnitude,
  });
}
