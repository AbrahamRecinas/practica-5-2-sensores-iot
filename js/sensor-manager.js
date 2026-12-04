/**
 * Gestor de sensores inerciales del navegador (DeviceOrientationEvent / DeviceMotionEvent).
 * - Solicita permisos iOS desde gesto de usuario (sin awaits previos) y es compatible directo en Android.
 * - Soporta respaldo deviceorientationabsolute y dispositivos sin magnetómetro (alpha null -> 0).
 * - Usa marcas de tiempo monotónicas performance.now(), evita falsos positivos de señal obsoleta
 *   cuando el teléfono está quieto y estima gravedad por pasa-bajos si event.acceleration es null.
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
export function createGravityEstimator({ tauSeconds = 0.65, warmupMs = 100, minSamples = 3 } = {}) {
  let g = { x: 0, y: 0, z: 0 };
  let initialized = false;
  let warmedUp = false;
  let firstTs = null;
  let lastTs = null;
  let sampleCount = 0;

  function reset() {
    g = { x: 0, y: 0, z: 0 };
    initialized = false;
    warmedUp = false;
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
    const accMag = Math.hypot(ax, ay, az);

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

    // Congelar la estimación de gravedad durante picos dinámicos para no corromper g al agitar fuerte
    const isDynamicSpike = warmedUp && Math.abs(accMag - 9.81) > 2.5;
    if (!isDynamicSpike) {
      const dtSec = Math.min(dtMs / 1000, 0.25);
      const alpha = tauSeconds / (tauSeconds + dtSec);
      g.x = alpha * g.x + (1 - alpha) * ax;
      g.y = alpha * g.y + (1 - alpha) * ay;
      g.z = alpha * g.z + (1 - alpha) * az;
    }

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

    if (gMag < 6.5 || gMag > 13.5) {
      warmedUp = false;
      return {
        linearAccel: { x: ax - g.x, y: ay - g.y, z: az - g.z },
        gravityReliable: false,
        gravityMag: gMag,
        reason: "GRAVITY_MAGNITUDE_INVALID",
      };
    }

    warmedUp = true;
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
  sampleStaleMs = 1500,
  desktopDetectMs = 1500,
  onSample = null,
  onStale = null,
  onStatusChange = null,
  onLog = null,
} = {}) {
  let active = false;
  let screenAngle = readScreenAngle();
  let lastOrientation = null; // { alpha, beta, gamma, timestampMs, alphaAvailable }
  let lastOrientationTs = -Infinity;
  let lastPrimaryOrientationTs = -Infinity;
  let lastMotionTs = -Infinity;
  let lastValidSampleTs = -Infinity;
  let receivedAnyValidSample = false;
  let alphaNullWarned = false;
  let nativeLinearSeenNonZero = false;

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
    emitStatus(active ? (staleNotified ? "stale" : "active") : "inactive", `Pantalla ${screenAngle}°`);
  }

  function processOrientationEvent(event, sourceName) {
    if (!active) return;
    const now = performance.now();

    // Si deviceorientation estándar está activo (< 400 ms), ignorar el fallback absoluto para no duplicar
    if (sourceName === "absolute" && (now - lastPrimaryOrientationTs) < 400) {
      return;
    }

    if (now < lastOrientationTs) return; // Descartar marcas no monotónicas

    if (!isFiniteNum(event.beta) || !isFiniteNum(event.gamma)) {
      return;
    }

    const alphaAvailable = isFiniteNum(event.alpha);
    const alphaVal = alphaAvailable ? Number(event.alpha) : 0;

    if (!alphaAvailable && !alphaNullWarned) {
      alphaNullWarned = true;
      log("warn", "Magnetómetro (alpha) no disponible; inclinación β/γ activa y brújula fija en 0°.");
    }

    if (sourceName === "primary") {
      lastPrimaryOrientationTs = now;
    }

    lastOrientationTs = now;
    lastValidSampleTs = now;
    if (staleNotified) {
      staleNotified = false;
      emitStatus("active", "Señal de sensores restablecida", { desktopFallbackSuggested: false });
    }

    if (!receivedAnyValidSample) {
      receivedAnyValidSample = true;
      if (desktopTimer !== null) {
        clearTimeout(desktopTimer);
        desktopTimer = null;
      }
      emitStatus("active", "Sensores inerciales activos", { desktopFallbackSuggested: false });
    }

    lastOrientation = {
      alpha: alphaVal,
      beta: Number(event.beta),
      gamma: Number(event.gamma),
      absolute: Boolean(event.absolute || sourceName === "absolute"),
      alphaAvailable,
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
          alphaAvailable: lastOrientation.alphaAvailable,
          timestampMs: now,
          screenAngle,
        },
        stale: false,
      });
    }
  }

  function handleDeviceOrientation(event) {
    processOrientationEvent(event, "primary");
  }

  function handleDeviceOrientationAbsolute(event) {
    processOrientationEvent(event, "absolute");
  }

  function handleDeviceMotion(event) {
    if (!active) return;
    const now = performance.now();
    if (now < lastMotionTs) return;
    lastMotionTs = now;

    const acc = event.acceleration;
    const accG = event.accelerationIncludingGravity;
    const hasFiniteLinear = Boolean(acc && isFiniteNum(acc.x) && isFiniteNum(acc.y) && isFiniteNum(acc.z));
    const hasFiniteAccG = Boolean(accG && isFiniteNum(accG.x) && isFiniteNum(accG.y) && isFiniteNum(accG.z));

    if (hasFiniteLinear) {
      const linearAbsSum = Math.abs(Number(acc.x)) + Math.abs(Number(acc.y)) + Math.abs(Number(acc.z));
      if (linearAbsSum > 0.05) {
        nativeLinearSeenNonZero = true;
      }
    }

    const est = hasFiniteAccG ? gravityEstimator.update(accG, lastOrientation, now) : null;

    let linearAccel = null;
    let gravityReliable = false;
    let accelSource = "unavailable";
    let accelSourceLabel = "No fiable";
    let gravityReason = "NO_DATA";

    if (hasFiniteLinear && (nativeLinearSeenNonZero || !hasFiniteAccG)) {
      linearAccel = { x: Number(acc.x), y: Number(acc.y), z: Number(acc.z) };
      gravityReliable = true;
      accelSource = "hardware_linear";
      accelSourceLabel = "Lineal nativa";
      gravityReason = "NATIVE_LINEAR_ACCEL";
    } else if (est) {
      linearAccel = est.linearAccel;
      gravityReliable = est.gravityReliable;
      accelSource = "lowpass_estimated";
      accelSourceLabel = gravityReliable ? "Estimada sin gravedad" : "No fiable";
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
        accelSourceLabel,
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
        log("warn", `Muestras pausadas (> ${sampleStaleMs} ms sin eventos de sensor).`);
        emitStatus("stale", "Muestras pausadas / sin señal");
        if (typeof onStale === "function") {
          onStale({ timestampMs: now, elapsedMs: now - lastValidSampleTs });
        }
      }
    }, 250);

    desktopTimer = setTimeout(() => {
      if (!active || receivedAnyValidSample) return;
      log(
        "warn",
        "Sin lecturas de sensores físicos. En Android revisa «Sensores de movimiento» en Chrome o desactiva Escudos en Brave; en iOS acepta permisos; en escritorio usa Simulador local."
      );
      emitStatus("no_hardware", "Sin lecturas · revisa permisos o usa Simulador", {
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
      const msg = "Sensores bloqueados: abre la aplicación en HTTPS (obligatorio en Android e iOS).";
      log("error", msg);
      emitStatus("insecure", msg, { desktopFallbackSuggested: true });
      return { ok: false, reason: "INSECURE_CONTEXT", message: msg };
    }

    const hasOrientation = typeof window.DeviceOrientationEvent !== "undefined";
    const hasMotion = typeof window.DeviceMotionEvent !== "undefined";

    if (!hasOrientation && !hasMotion) {
      const msg =
        "Este navegador no expone sensores inerciales. Abre en navegador móvil HTTPS (Android/iOS) o usa Simulador local.";
      log("warn", msg);
      emitStatus("unsupported", msg, { desktopFallbackSuggested: true });
      return { ok: false, reason: "API_UNSUPPORTED", message: msg };
    }

    // Solicitar permisos cuando existan (iOS 13+) de forma inmediata en el gesto de usuario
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
          const msg =
            "Permiso de sensores denegado. En iOS habilítalo en Safari/Ajustes; en Android activa «Sensores de movimiento» en Chrome o desactiva Escudos en Brave.";
          log("error", msg);
          emitStatus("denied", msg);
          return { ok: false, reason: "PERMISSION_DENIED", message: msg };
        }
      } catch (err) {
        const msg =
          err?.message ||
          "No se obtuvo permiso de sensores. Verifica HTTPS, «Sensores de movimiento» (Android Chrome/Brave) o permisos en iOS.";
        log("error", msg);
        emitStatus("denied", msg);
        return { ok: false, reason: "PERMISSION_ERROR", message: msg };
      }
    }

    active = true;
    receivedAnyValidSample = false;
    staleNotified = false;
    alphaNullWarned = false;
    nativeLinearSeenNonZero = false;
    lastOrientation = null;
    lastOrientationTs = -Infinity;
    lastPrimaryOrientationTs = -Infinity;
    lastMotionTs = -Infinity;
    lastValidSampleTs = performance.now();
    screenAngle = readScreenAngle();
    gravityEstimator.reset();

    if (hasOrientation) {
      window.addEventListener("deviceorientation", handleDeviceOrientation, true);
      window.addEventListener("deviceorientationabsolute", handleDeviceOrientationAbsolute, true);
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
    log("info", "Sensores activados; esperando primeras muestras...");
    emitStatus("listening", "Esperando muestras...");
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
      window.removeEventListener("deviceorientationabsolute", handleDeviceOrientationAbsolute, true);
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
