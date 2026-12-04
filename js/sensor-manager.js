/**
 * Gestor de sensores inerciales del navegador (DeviceOrientationEvent / DeviceMotionEvent).
 * - Solicita permisos iOS desde gesto de usuario (sin awaits previos) y es compatible directo en Android.
 * - Usa marcas de tiempo monotónicas performance.now(), detecta muestras atrasadas/obsoletas,
 *   normaliza por orientación de pantalla y estima gravedad por pasa-bajos si falta acceleration.
 * - Retira todos los listeners y temporizadores limpiamente en desactivar().
 */

import { computeWorldUpInDeviceFrame } from "./shake-engine.js";

function isFiniteNum(v) {
  return v !== null && v !== undefined && typeof v !== "boolean" && Number.isFinite(Number(v));
}

export function readScreenAngle() {
  if (typeof window === "undefined") return 0;
  const raw =
    window.screen?.orientation?.angle !== undefined
      ? Number(window.screen.orientation.angle)
      : typeof window.orientation === "number"
      ? Number(window.orientation)
      : 0;
  return ((Math.round(raw / 90) * 90) % 360 + 360) % 360;
}

/**
 * Estimador pasa-bajos de gravedad para dispositivos donde event.acceleration es null.
 * Valida módulo gravitacional esperado [7.0, 12.5] m/s² tras calentamiento y corrige
 * convención de signo (p. ej. iOS accelerationIncludingGravity invertido respecto a W3C).
 */
export function createGravityEstimator({ tauSeconds = 0.25, warmupMs = 150, minSamples = 5 } = {}) {
  let g = { x: 0, y: 0, z: 0 };
  let initialized = false;
  let firstTs = null;
  let lastTs = null;
  let sampleCount = 0;

  function reset() {
    g = { x: 0, y: 0, z: 0 };
    initialized = false;
    firstTs = null;
    lastTs = null;
    sampleCount = 0;
  }

  function update(accelWithGravity, orientation, timestampMs) {
    if (
      !accelWithGravity ||
      !isFiniteNum(accelWithGravity.x) ||
      !isFiniteNum(accelWithGravity.y) ||
      !isFiniteNum(accelWithGravity.z) ||
      !isFiniteNum(timestampMs)
    ) {
      return { linearAccel: null, gravityReliable: false, reason: "NULL_ACCEL_DATA" };
    }

    const ax = Number(accelWithGravity.x);
    const ay = Number(accelWithGravity.y);
    const az = Number(accelWithGravity.z);
    const ts = Number(timestampMs);

    if (!initialized) {
      g = { x: ax, y: ay, z: az };
      initialized = true;
      firstTs = ts;
      lastTs = ts;
      sampleCount = 1;
      return { linearAccel: { x: 0, y: 0, z: 0 }, gravityReliable: false, reason: "GRAVITY_WARMING_UP" };
    }

    const dtMs = Math.max(1, ts - lastTs);
    lastTs = ts;
    sampleCount += 1;

    const dtSec = Math.min(dtMs / 1000, 0.25);
    const alpha = tauSeconds / (tauSeconds + dtSec);

    g.x = alpha * g.x + (1 - alpha) * ax;
    g.y = alpha * g.y + (1 - alpha) * ay;
    g.z = alpha * g.z + (1 - alpha) * az;

    const gMag = Math.hypot(g.x, g.y, g.z);
    const elapsedWarmup = ts - firstTs;
    if (sampleCount < minSamples || elapsedWarmup < warmupMs) {
      return {
        linearAccel: { x: ax - g.x, y: ay - g.y, z: az - g.z },
        gravityReliable: false,
        gravityMag: gMag,
        reason: "GRAVITY_WARMING_UP",
      };
    }

    if (gMag < 7.0 || gMag > 12.5) {
      return {
        linearAccel: { x: ax - g.x, y: ay - g.y, z: az - g.z },
        gravityReliable: false,
        gravityMag: gMag,
        reason: "GRAVITY_MAGNITUDE_INVALID",
      };
    }

    let lx = ax - g.x;
    let ly = ay - g.y;
    let lz = az - g.z;

    // Verificar signo respecto a "arriba del mundo": si g apunta en -up_device (iOS), invertir lineal
    if (orientation && isFiniteNum(orientation.beta) && isFiniteNum(orientation.gamma)) {
      const up = computeWorldUpInDeviceFrame(orientation.beta, orientation.gamma);
      const dot = g.x * up.x + g.y * up.y + g.z * up.z;
      if (dot < -2.0) {
        lx = -lx;
        ly = -ly;
        lz = -lz;
      }
    }

    return {
      linearAccel: { x: lx, y: ly, z: lz },
      gravityReliable: true,
      gravityMag: gMag,
      reason: "LOWPASS_ESTIMATED",
    };
  }

  return { update, reset };
}

export function createSensorManager({
  sampleStaleMs = 600,
  desktopDetectMs = 1200,
  onSample = null,
  onStale = null,
  onStatusChange = null,
  onLog = null,
} = {}) {
  let active = false;
  let screenAngle = readScreenAngle();
  let lastOrientation = null; // { alpha, beta, gamma, timestampMs }
  let lastOrientationTs = -Infinity;
  let lastMotionTs = -Infinity;
  let lastValidSampleTs = -Infinity;
  let receivedAnyValidSample = false;

  let staleTimer = null;
  let desktopTimer = null;
  let staleNotified = false;

  const gravityEstimator = createGravityEstimator();

  function log(level, message) {
    if (typeof onLog === "function") onLog(level, message);
  }

  function emitStatus(status, detail = "", extra = {}) {
    if (typeof onStatusChange === "function") {
      onStatusChange({ active, status, detail, screenAngle, ...extra });
    }
  }

  function handleScreenOrientationChange() {
    screenAngle = readScreenAngle();
    log("info", `Orientación de pantalla normalizada a ${screenAngle}°.`);
    emitStatus(active ? "active" : "inactive", `Pantalla ${screenAngle}°`);
  }

  function handleDeviceOrientation(event) {
    if (!active) return;
    const now = performance.now();
    if (now < lastOrientationTs) return; // Descartar marcas no monotónicas

    if (!isFiniteNum(event.alpha) || !isFiniteNum(event.beta) || !isFiniteNum(event.gamma)) {
      // Valores null (común en PC sin hardware o mientras inicializa)
      return;
    }

    lastOrientationTs = now;
    lastValidSampleTs = now;
    staleNotified = false;

    if (!receivedAnyValidSample) {
      receivedAnyValidSample = true;
      if (desktopTimer !== null) {
        clearTimeout(desktopTimer);
        desktopTimer = null;
      }
      emitStatus("active", "Sensores inerciales activos", { desktopFallbackSuggested: false });
    }

    lastOrientation = {
      alpha: Number(event.alpha),
      beta: Number(event.beta),
      gamma: Number(event.gamma),
      absolute: Boolean(event.absolute),
      timestampMs: now,
    };

    if (typeof onSample === "function") {
      onSample({
        type: "orientation",
        timestampMs: now,
        screenAngle,
        orientation: {
          alpha: lastOrientation.alpha,
          beta: lastOrientation.beta,
          gamma: lastOrientation.gamma,
          absolute: lastOrientation.absolute,
          timestampMs: now,
          screenAngle,
        },
        stale: false,
      });
    }
  }

  function handleDeviceMotion(event) {
    if (!active) return;
    const now = performance.now();
    if (now < lastMotionTs) return;
    lastMotionTs = now;

    const acc = event.acceleration;
    const accG = event.accelerationIncludingGravity;
    let linearAccel = null;
    let gravityReliable = false;
    let accelSource = "unavailable";
    let gravityReason = "NO_DATA";

    if (acc && isFiniteNum(acc.x) && isFiniteNum(acc.y) && isFiniteNum(acc.z)) {
      linearAccel = { x: Number(acc.x), y: Number(acc.y), z: Number(acc.z) };
      gravityReliable = true;
      accelSource = "hardware_linear";
      gravityReason = "NATIVE_LINEAR_ACCEL";
    } else if (accG && isFiniteNum(accG.x) && isFiniteNum(accG.y) && isFiniteNum(accG.z)) {
      const est = gravityEstimator.update(accG, lastOrientation, now);
      linearAccel = est.linearAccel;
      gravityReliable = est.gravityReliable;
      accelSource = "lowpass_estimated";
      gravityReason = est.reason;
    }

    if (linearAccel !== null) {
      lastValidSampleTs = Math.max(lastValidSampleTs, now);
      staleNotified = false;
    }

    if (typeof onSample === "function") {
      onSample({
        type: "motion",
        timestampMs: now,
        screenAngle,
        orientation: lastOrientation ? { ...lastOrientation, screenAngle } : null,
        linearAccel,
        gravityReliable,
        accelSource,
        gravityReason,
        stale: false,
      });
    }
  }

  function startWatchdogs() {
    stopWatchdogs();
    staleTimer = setInterval(() => {
      if (!active) return;
      const now = performance.now();
      if (receivedAnyValidSample && (now - lastValidSampleTs) > sampleStaleMs && !staleNotified) {
        staleNotified = true;
        log("warn", `Muestras de sensor atrasadas (> ${sampleStaleMs} ms sin señal válida).`);
        emitStatus("stale", "Señal atrasada / perdida");
        if (typeof onStale === "function") {
          onStale({ timestampMs: now, elapsedMs: now - lastValidSampleTs });
        }
      }
    }, 200);

    desktopTimer = setTimeout(() => {
      if (!active || receivedAnyValidSample) return;
      log("warn", "No se detectaron muestras físicas de sensores (entorno de escritorio o sin hardware).");
      emitStatus("no_hardware", "Sin sensores físicos · usa Simulador local", {
        desktopFallbackSuggested: true,
      });
    }, desktopDetectMs);
  }

  function stopWatchdogs() {
    if (staleTimer !== null) {
      clearInterval(staleTimer);
      staleTimer = null;
    }
    if (desktopTimer !== null) {
      clearTimeout(desktopTimer);
      desktopTimer = null;
    }
  }

  /**
   * Debe invocarse directamente desde un evento de usuario (click/tap) para iOS.
   */
  async function activar() {
    if (active) return { ok: true, alreadyActive: true };

    if (typeof window === "undefined") {
      emitStatus("unsupported", "Entorno sin navegador");
      return { ok: false, reason: "NO_WINDOW" };
    }

    if (!window.isSecureContext) {
      const msg = "Los sensores inerciales requieren contexto seguro (HTTPS).";
      log("error", msg);
      emitStatus("insecure", msg);
      return { ok: false, reason: "INSECURE_CONTEXT", message: msg };
    }

    const hasOrientation = typeof window.DeviceOrientationEvent !== "undefined";
    const hasMotion = typeof window.DeviceMotionEvent !== "undefined";

    if (!hasOrientation && !hasMotion) {
      const msg = "Este navegador/dispositivo no expone APIs DeviceOrientation/DeviceMotion.";
      log("warn", msg);
      emitStatus("unsupported", msg, { desktopFallbackSuggested: true });
      return { ok: false, reason: "API_UNSUPPORTED", message: msg };
    }

    // Solicitar permisos iOS de forma síncrona al inicio del gesto de usuario
    const oriPermFn =
      hasOrientation && typeof window.DeviceOrientationEvent.requestPermission === "function"
        ? () => window.DeviceOrientationEvent.requestPermission()
        : null;
    const motPermFn =
      hasMotion && typeof window.DeviceMotionEvent.requestPermission === "function"
        ? () => window.DeviceMotionEvent.requestPermission()
        : null;

    if (oriPermFn || motPermFn) {
      try {
        const results = await Promise.all([
          oriPermFn ? oriPermFn() : Promise.resolve("granted"),
          motPermFn ? motPermFn() : Promise.resolve("granted"),
        ]);
        if (results.some((r) => r !== "granted")) {
          const msg = "Permiso de sensores denegado por el usuario en iOS.";
          log("error", msg);
          emitStatus("denied", msg);
          return { ok: false, reason: "PERMISSION_DENIED", message: msg };
        }
      } catch (err) {
        const msg = err?.message || "No fue posible obtener permiso de sensores (iOS).";
        log("error", msg);
        emitStatus("denied", msg);
        return { ok: false, reason: "PERMISSION_ERROR", message: msg };
      }
    }

    active = true;
    receivedAnyValidSample = false;
    staleNotified = false;
    lastOrientation = null;
    lastOrientationTs = -Infinity;
    lastMotionTs = -Infinity;
    lastValidSampleTs = performance.now();
    screenAngle = readScreenAngle();
    gravityEstimator.reset();

    if (hasOrientation) {
      window.addEventListener("deviceorientation", handleDeviceOrientation, true);
    }
    if (hasMotion) {
      window.addEventListener("devicemotion", handleDeviceMotion, true);
    }
    if (window.screen?.orientation?.addEventListener) {
      window.screen.orientation.addEventListener("change", handleScreenOrientationChange);
    } else {
      window.addEventListener("orientationchange", handleScreenOrientationChange);
    }

    startWatchdogs();
    log("info", "Listeners de orientación y movimiento activados.");
    emitStatus("listening", "Esperando muestras del sensor...");
    return { ok: true };
  }

  function desactivar() {
    if (!active) return;
    active = false;
    stopWatchdogs();
    gravityEstimator.reset();
    lastOrientation = null;
    receivedAnyValidSample = false;

    if (typeof window !== "undefined") {
      window.removeEventListener("deviceorientation", handleDeviceOrientation, true);
      window.removeEventListener("devicemotion", handleDeviceMotion, true);
      if (window.screen?.orientation?.removeEventListener) {
        window.screen.orientation.removeEventListener("change", handleScreenOrientationChange);
      } else {
        window.removeEventListener("orientationchange", handleScreenOrientationChange);
      }
    }

    log("info", "Sensores desactivados y listeners liberados.");
    emitStatus("inactive", "Inactivos");
  }

  return {
    activar,
    desactivar,
    isActive: () => active,
    hasValidHardwareSamples: () => receivedAnyValidSample,
    getScreenAngle: () => screenAngle,
  };
}
