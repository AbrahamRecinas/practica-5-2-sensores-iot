/**
 * Máquina de estados determinista y controlador de seguridad para sensores IoT.
 * Cero dependencias de DOM o APIs de navegador. Usa adaptadores inyectados.
 * Estados: DESARMADO, LOCAL, ARMADO, ENVIANDO, ERROR.
 *
 * Comportamiento del botón de habilitación mantenida (hombre muerto):
 * - En Modo LOCAL: requiere sensores iniciados/válidos, calibración y postura neutral -> entra en LOCAL.
 * - En Modo REMOTO: requiere además API AWS, WSS, sesión y catálogo real -> entra en ARMADO.
 * - Al soltar el botón o ante fallo/pérdida de señal: desarma a DESARMADO y emite 12 · DETENER.
 */

export const CONTROLLER_STATES = Object.freeze({
  DESARMADO: "DESARMADO",
  LOCAL: "LOCAL",
  ARMADO: "ARMADO",
  ENVIANDO: "ENVIANDO",
  ERROR: "ERROR",
});

export const CONTROL_MODES = Object.freeze({
  LOCAL: "LOCAL",
  REMOTO: "REMOTO",
});

const STOP_CODE = 12;

const DEFAULT_CONFIG = Object.freeze({
  stabilityMs: 250,
  sampleStaleMs: 1500,
  shakePulseMs: 0,
});

export function createCommandController(options = {}) {
  const onDispatchCommand = typeof options.onDispatchCommand === "function" ? options.onDispatchCommand : null;
  const onStateChange = typeof options.onStateChange === "function" ? options.onStateChange : null;
  const onEvent = typeof options.onEvent === "function" ? options.onEvent : null;

  let config = {
    stabilityMs: Number(options.stabilityMs ?? DEFAULT_CONFIG.stabilityMs),
    sampleStaleMs: Number(options.sampleStaleMs ?? DEFAULT_CONFIG.sampleStaleMs),
    shakePulseMs: Number(options.shakePulseMs ?? DEFAULT_CONFIG.shakePulseMs),
  };

  let state = CONTROLLER_STATES.DESARMADO;
  let controlMode = CONTROL_MODES.LOCAL;
  let running = false;
  let deadmanHeld = false;
  let isCalibrated = false;
  let isNeutral = false;
  let neutralDeviationDeg = null;
  let requireNeutralRearm = false;
  let orientationSuspended = false;

  let channels = {
    apiOnline: false,
    wsOnline: false,
    authenticated: false,
    sensorsValid: false,
  };

  let userRole = "LOCAL";
  let catalogMap = new Map();

  let pendingCandidate = null; // { physicalCode, label, sinceMs }
  let activeShakePulse = null; // { physicalCode, label, startedAtMs, endsAtMs }
  let lastSampleAtMs = null;
  let lastDispatchedCode = null;
  let lastDispatchedAtMs = null;
  let lastRequestedCommand = null;
  let lastError = null;
  let epoch = 0; // Invalida respuestas HTTP tardías tras desarme, error o paro
  let pendingDispatchCount = 0;

  function emitEvent(type, payload = {}) {
    if (onEvent) {
      onEvent({
        type,
        ...payload,
        timestampMs: payload.timestampMs ?? Date.now(),
      });
    }
  }

  function notifyState() {
    if (onStateChange) {
      onStateChange(getState());
    }
  }

  function isCatalogReady() {
    return catalogMap.size > 0 && catalogMap.has(STOP_CODE);
  }

  function getMissingArmRequirements() {
    const missing = [];
    if (!running) missing.push("Activa los sensores primero");
    if (running && !channels.sensorsValid) {
      missing.push("Sensores sin lecturas válidas (abre en HTTPS o usa simulador)");
    }
    if (running && channels.sensorsValid && !isCalibrated) {
      missing.push("Presiona Calibrar en postura cómoda");
    }
    if (running && channels.sensorsValid && isCalibrated && (!isNeutral || requireNeutralRearm)) {
      const devStr = Number.isFinite(neutralDeviationDeg)
        ? ` (desvío ${neutralDeviationDeg.toFixed(1)}°)`
        : "";
      missing.push(`Regresa el teléfono a zona neutral para armar${devStr}`);
    }
    if (controlMode === CONTROL_MODES.REMOTO) {
      if (!channels.apiOnline || !channels.wsOnline || !channels.authenticated || !isCatalogReady()) {
        missing.push("Conecta WSS/Sesión o activa Modo LOCAL");
      }
      if (state === CONTROLLER_STATES.ERROR) {
        missing.push("Error de canal activo (reconecta WSS o pasa a Modo LOCAL)");
      }
    }
    return missing;
  }

  function getArmDiagnostic() {
    const missing = getMissingArmRequirements();
    if (missing.length > 0) return missing[0];
    return controlMode === CONTROL_MODES.LOCAL
      ? "Listo en neutral · mantén presionado para probar en Modo LOCAL"
      : "Listo en neutral · mantén presionado para armar y operar en AWS";
  }

  function canArm() {
    return getMissingArmRequirements().length === 0;
  }

  function isChannelAvailableForEmergencyStop() {
    return Boolean(channels.apiOnline && channels.authenticated && catalogMap.has(STOP_CODE));
  }

  function resolveCommandEntry(physicalCode) {
    const entry = catalogMap.get(physicalCode) ?? null;
    if (!entry) {
      if (controlMode === CONTROL_MODES.LOCAL) {
        return {
          allowed: true,
          entry: {
            id_comando: null,
            codigo_fisico: physicalCode,
            nombre: physicalCode === STOP_CODE ? "Detener" : `Comando ${physicalCode}`,
            activo: true,
            permitido_invitado: true,
          },
          reason: null,
        };
      }
      return { allowed: false, entry: null, reason: "COMANDO_NO_EN_CATALOGO" };
    }

    if (physicalCode === STOP_CODE) {
      return { allowed: true, entry, reason: null };
    }

    const active = entry.activo === true || entry.activo === 1;
    const capActive = entry.capacidad_activa === undefined || entry.capacidad_activa === true || entry.capacidad_activa === 1;
    const baseActive = entry.base_activa === undefined || entry.base_activa === true || entry.base_activa === 1;
    if (!active || !capActive || !baseActive) {
      return { allowed: false, entry, reason: "COMANDO_INACTIVO" };
    }

    const guestAllowed = entry.permitido_invitado === true || entry.permitido_invitado === 1;
    if (userRole === "INVITADO" && !guestAllowed) {
      return { allowed: false, entry, reason: "RESTRINGIDO_INVITADO" };
    }

    return { allowed: true, entry, reason: null };
  }

  function dispatch(physicalCode, meta = {}) {
    const nowMs = meta.nowMs ?? Date.now();
    const isEmergency = Boolean(meta.isEmergency || physicalCode === STOP_CODE);

    if (!meta.force && lastDispatchedCode === physicalCode) {
      return { dispatched: false, reason: "DUPLICATE_SUPPRESSED" };
    }

    const resolution = resolveCommandEntry(physicalCode);
    if (!resolution.allowed) {
      emitEvent("command_blocked", {
        physicalCode,
        reason: resolution.reason,
        timestampMs: nowMs,
      });
      return { dispatched: false, reason: resolution.reason };
    }

    const entry = resolution.entry;
    lastDispatchedCode = physicalCode;
    lastDispatchedAtMs = nowMs;
    lastRequestedCommand = {
      physicalCode,
      idComando: entry.id_comando ?? null,
      nombre: entry.nombre,
      mode: controlMode,
      isEmergency,
      reason: meta.reason || "GESTURE",
      requestedAtMs: nowMs,
    };

    emitEvent("command_requested", { ...lastRequestedCommand, timestampMs: nowMs });

    if (controlMode === CONTROL_MODES.LOCAL || meta.localOnly) {
      if (onDispatchCommand) {
        try {
          onDispatchCommand({
            physicalCode,
            idComando: entry.id_comando ?? null,
            nombre: entry.nombre,
            mode: CONTROL_MODES.LOCAL,
            isEmergency,
            reason: meta.reason || "LOCAL_SIMULATION",
            epoch,
          });
        } catch {
          // Adaptador local no debe romper flujo local
        }
      }
      notifyState();
      return { dispatched: true, mode: CONTROL_MODES.LOCAL, command: lastRequestedCommand };
    }

    if (!isChannelAvailableForEmergencyStop() && isEmergency) {
      emitEvent("stop_skipped_no_channel", {
        physicalCode: STOP_CODE,
        reason: meta.reason || "NO_NETWORK_CHANNEL",
        timestampMs: nowMs,
      });
      notifyState();
      return { dispatched: false, reason: "NO_NETWORK_CHANNEL" };
    }

    const dispatchEpoch = epoch;
    const shouldEnterSending =
      state === CONTROLLER_STATES.ARMADO || state === CONTROLLER_STATES.ENVIANDO;

    if (shouldEnterSending) {
      state = CONTROLLER_STATES.ENVIANDO;
    }
    pendingDispatchCount += 1;
    notifyState();

    if (!onDispatchCommand) {
      pendingDispatchCount = Math.max(0, pendingDispatchCount - 1);
      if (state === CONTROLLER_STATES.ENVIANDO && pendingDispatchCount === 0 && deadmanHeld) {
        state = CONTROLLER_STATES.ARMADO;
      }
      notifyState();
      return { dispatched: true, mode: CONTROL_MODES.REMOTO, command: lastRequestedCommand };
    }

    let resultPromise;
    try {
      resultPromise = Promise.resolve(
        onDispatchCommand({
          physicalCode,
          idComando: entry.id_comando,
          nombre: entry.nombre,
          mode: CONTROL_MODES.REMOTO,
          isEmergency,
          reason: meta.reason || "GESTURE",
          epoch: dispatchEpoch,
        })
      );
    } catch (err) {
      resultPromise = Promise.reject(err);
    }

    resultPromise.then(
      (res) => {
        pendingDispatchCount = Math.max(0, pendingDispatchCount - 1);
        if (dispatchEpoch !== epoch) {
          emitEvent("late_response_ignored", {
            physicalCode,
            dispatchEpoch,
            currentEpoch: epoch,
            timestampMs: Date.now(),
          });
          notifyState();
          return;
        }
        if (state === CONTROLLER_STATES.ENVIANDO && pendingDispatchCount === 0) {
          state = deadmanHeld && controlMode === CONTROL_MODES.REMOTO
            ? CONTROLLER_STATES.ARMADO
            : CONTROLLER_STATES.DESARMADO;
        }
        emitEvent("command_accepted", {
          physicalCode,
          idComando: entry.id_comando,
          nombre: entry.nombre,
          response: res ?? null,
          timestampMs: Date.now(),
        });
        notifyState();
      },
      (err) => {
        pendingDispatchCount = Math.max(0, pendingDispatchCount - 1);
        if (dispatchEpoch !== epoch) {
          emitEvent("late_error_ignored", {
            physicalCode,
            dispatchEpoch,
            currentEpoch: epoch,
            timestampMs: Date.now(),
          });
          notifyState();
          return;
        }
        onChannelFailure({
          source: "REST",
          message: err?.message || "Error al enviar comando REST",
          nowMs: Date.now(),
          skipRemoteStop: true,
        });
      }
    );

    return { dispatched: true, mode: CONTROL_MODES.REMOTO, command: lastRequestedCommand };
  }

  function disarmSafely({
    reason = "SAFETY_DISARM",
    message = "Desarme de seguridad",
    nextState = CONTROLLER_STATES.DESARMADO,
    nowMs = Date.now(),
    attemptRemoteStop = true,
  } = {}) {
    const wasArmedOrActive =
      state === CONTROLLER_STATES.LOCAL ||
      state === CONTROLLER_STATES.ARMADO ||
      state === CONTROLLER_STATES.ENVIANDO ||
      deadmanHeld ||
      activeShakePulse !== null ||
      (lastDispatchedCode !== null && lastDispatchedCode !== STOP_CODE);

    epoch += 1;
    pendingDispatchCount = 0;
    deadmanHeld = false;
    pendingCandidate = null;
    activeShakePulse = null;
    orientationSuspended = false;
    state = nextState;

    if (nextState === CONTROLLER_STATES.ERROR) {
      lastError = message;
    }

    emitEvent("disarmed", { reason, message, nextState, timestampMs: nowMs });

    if (attemptRemoteStop && controlMode === CONTROL_MODES.REMOTO && wasArmedOrActive) {
      if (isChannelAvailableForEmergencyStop()) {
        dispatch(STOP_CODE, {
          force: true,
          isEmergency: true,
          reason,
          nowMs,
        });
      } else {
        emitEvent("stop_skipped_no_channel", {
          physicalCode: STOP_CODE,
          reason,
          message: "Sin canal disponible para enviar 12 · DETENER remoto.",
          timestampMs: nowMs,
        });
      }
    } else if (controlMode === CONTROL_MODES.LOCAL && wasArmedOrActive) {
      dispatch(STOP_CODE, {
        force: true,
        isEmergency: true,
        reason,
        nowMs,
        localOnly: true,
      });
    }

    notifyState();
  }

  function finishShakePulse(nowMs) {
    if (!activeShakePulse) return false;
    const endedPulse = activeShakePulse;
    activeShakePulse = null;
    requireNeutralRearm = true;
    orientationSuspended = true;
    pendingCandidate = null;

    if (controlMode === CONTROL_MODES.REMOTO) {
      epoch += 1;
      pendingDispatchCount = 0;
      const hadChannel = isChannelAvailableForEmergencyStop();
      deadmanHeld = false;
      state = CONTROLLER_STATES.DESARMADO;

      if (hadChannel) {
        dispatch(STOP_CODE, {
          force: true,
          isEmergency: true,
          reason: "SHAKE_PULSE_END",
          nowMs,
        });
      } else {
        emitEvent("stop_skipped_no_channel", {
          physicalCode: STOP_CODE,
          reason: "SHAKE_PULSE_END",
          timestampMs: nowMs,
        });
      }
      emitEvent("shake_pulse_completed", {
        physicalCode: endedPulse.physicalCode,
        requireNeutralRearm: true,
        timestampMs: nowMs,
      });
      notifyState();
      return true;
    }

    // En modo LOCAL: emitir 12 · DETENER local y exigir retorno a neutral antes de rearmar
    deadmanHeld = false;
    state = CONTROLLER_STATES.DESARMADO;
    dispatch(STOP_CODE, {
      force: true,
      isEmergency: true,
      reason: "SHAKE_PULSE_END",
      nowMs,
      localOnly: true,
    });
    emitEvent("shake_pulse_completed", {
      physicalCode: endedPulse.physicalCode,
      requireNeutralRearm: true,
      timestampMs: nowMs,
    });
    notifyState();
    return true;
  }

  // ====================================================================
  // API pública: iniciar, detener, actualizar + seguridad
  // ====================================================================

  function iniciar({ nowMs = Date.now() } = {}) {
    running = true;
    lastSampleAtMs = nowMs;
    pendingCandidate = null;
    activeShakePulse = null;
    orientationSuspended = false;
    deadmanHeld = false;
    lastError = null;
    // Inicia siempre DESARMADO: requiere mantener presionado el botón para pasar a LOCAL o ARMADO
    state = CONTROLLER_STATES.DESARMADO;
    emitEvent("controller_started", { controlMode, state, timestampMs: nowMs });
    notifyState();
    return getState();
  }

  function detener({
    emergency = true,
    stopSensors = false,
    reason = "DETENER",
    nowMs = Date.now(),
  } = {}) {
    if (stopSensors) {
      running = false;
      channels.sensorsValid = false;
      isCalibrated = false;
      isNeutral = false;
      neutralDeviationDeg = null;
    }
    pendingCandidate = null;
    activeShakePulse = null;

    if (emergency) {
      epoch += 1;
      pendingDispatchCount = 0;
      deadmanHeld = false;
      orientationSuspended = false;
      lastError = null;
      state = CONTROLLER_STATES.DESARMADO;
      if (controlMode === CONTROL_MODES.REMOTO) {
        if (isChannelAvailableForEmergencyStop()) {
          dispatch(STOP_CODE, {
            force: true,
            isEmergency: true,
            reason,
            nowMs,
          });
        } else {
          emitEvent("stop_skipped_no_channel", {
            physicalCode: STOP_CODE,
            reason,
            message: "Canal no disponible para enviar 12 · DETENER remoto.",
            timestampMs: nowMs,
          });
        }
      } else {
        dispatch(STOP_CODE, {
          force: true,
          isEmergency: true,
          reason,
          nowMs,
          localOnly: true,
        });
      }
      notifyState();
      return { stopped: true, reason };
    }

    disarmSafely({
      reason,
      message: "Controlador detenido",
      nextState: CONTROLLER_STATES.DESARMADO,
      nowMs,
      attemptRemoteStop: true,
    });
    return { stopped: true, reason };
  }

  function setControlMode(mode, { nowMs = Date.now() } = {}) {
    const nextMode = mode === CONTROL_MODES.REMOTO ? CONTROL_MODES.REMOTO : CONTROL_MODES.LOCAL;
    if (nextMode === controlMode) return getState();

    disarmSafely({
      reason: "MODE_CHANGED",
      message: `Cambio de modo a ${nextMode}`,
      nextState: CONTROLLER_STATES.DESARMADO,
      nowMs,
      attemptRemoteStop: controlMode === CONTROL_MODES.REMOTO,
    });

    controlMode = nextMode;
    lastDispatchedCode = null;
    lastError = null;
    state = CONTROLLER_STATES.DESARMADO;
    emitEvent("mode_changed", { controlMode, state, timestampMs: nowMs });
    notifyState();
    return getState();
  }

  function setDeadmanHeld(held, { nowMs = Date.now() } = {}) {
    const nextHeld = Boolean(held);
    if (!nextHeld) {
      if (
        deadmanHeld ||
        state === CONTROLLER_STATES.LOCAL ||
        state === CONTROLLER_STATES.ARMADO ||
        state === CONTROLLER_STATES.ENVIANDO
      ) {
        disarmSafely({
          reason: "DEADMAN_RELEASED",
          message: "Habilitación mantenida liberada",
          nextState: CONTROLLER_STATES.DESARMADO,
          nowMs,
          attemptRemoteStop: true,
        });
      } else {
        deadmanHeld = false;
        notifyState();
      }
      return { armed: false, state, missing: [] };
    }

    const missing = getMissingArmRequirements();
    if (missing.length > 0) {
      deadmanHeld = false;
      emitEvent("arm_blocked", { missing, diagnostic: missing[0], timestampMs: nowMs });
      notifyState();
      return { armed: false, state, missing };
    }

    deadmanHeld = true;
    state =
      controlMode === CONTROL_MODES.LOCAL
        ? CONTROLLER_STATES.LOCAL
        : CONTROLLER_STATES.ARMADO;
    lastDispatchedCode = null;
    pendingCandidate = null;
    emitEvent("armed", { controlMode, state, timestampMs: nowMs });
    notifyState();
    return { armed: true, state, missing: [] };
  }

  function setChannels(patch = {}, { nowMs = Date.now() } = {}) {
    const prev = { ...channels };
    channels = {
      apiOnline: patch.apiOnline !== undefined ? Boolean(patch.apiOnline) : channels.apiOnline,
      wsOnline: patch.wsOnline !== undefined ? Boolean(patch.wsOnline) : channels.wsOnline,
      authenticated: patch.authenticated !== undefined ? Boolean(patch.authenticated) : channels.authenticated,
      sensorsValid: patch.sensorsValid !== undefined ? Boolean(patch.sensorsValid) : channels.sensorsValid,
    };

    const lostSensors = prev.sensorsValid && !channels.sensorsValid;
    const lostRemoteNetwork =
      (prev.apiOnline && !channels.apiOnline) ||
      (prev.wsOnline && !channels.wsOnline) ||
      (prev.authenticated && !channels.authenticated);

    if (
      (lostSensors && (state === CONTROLLER_STATES.LOCAL || state === CONTROLLER_STATES.ARMADO || state === CONTROLLER_STATES.ENVIANDO)) ||
      (lostRemoteNetwork && controlMode === CONTROL_MODES.REMOTO && (state === CONTROLLER_STATES.ARMADO || state === CONTROLLER_STATES.ENVIANDO))
    ) {
      disarmSafely({
        reason: "CHANNEL_LOST",
        message: lostSensors ? "Señal de sensores perdida" : "Se perdió un canal obligatorio (API/WSS/Sesión)",
        nextState: CONTROLLER_STATES.DESARMADO,
        nowMs,
        attemptRemoteStop: true,
      });
      return getState();
    }

    notifyState();
    return getState();
  }

  function setCatalog(list = []) {
    catalogMap = new Map();
    if (Array.isArray(list)) {
      list.forEach((item) => {
        const cf = Number(item?.codigo_fisico ?? item?.codigo);
        if (!Number.isInteger(cf) || cf < 1) return;
        const isBase = item?.duracion_ms === null || item?.duracion_ms === undefined || Number(item.duracion_ms) <= 0;
        if (!catalogMap.has(cf) || isBase) {
          catalogMap.set(cf, {
            id_comando: item.id_comando !== undefined && item.id_comando !== null ? Number(item.id_comando) : null,
            codigo_fisico: cf,
            nombre: String(item.nombre || `Comando ${cf}`),
            activo: item.activo !== false && item.activo !== 0,
            permitido_invitado: item.permitido_invitado === true || item.permitido_invitado === 1,
            capacidad_activa: item.capacidad_activa !== false && item.capacidad_activa !== 0,
            base_activa: item.base_activa !== false && item.base_activa !== 0,
          });
        }
      });
    }
    notifyState();
    return getState();
  }

  function setUserRole(role) {
    userRole = String(role || "LOCAL").toUpperCase();
    notifyState();
  }

  function setConfig(patch = {}) {
    config = {
      ...config,
      ...(patch || {}),
    };
  }

  function onVisibilityHidden({ nowMs = Date.now() } = {}) {
    if (
      state === CONTROLLER_STATES.LOCAL ||
      state === CONTROLLER_STATES.ARMADO ||
      state === CONTROLLER_STATES.ENVIANDO ||
      deadmanHeld ||
      activeShakePulse !== null
    ) {
      disarmSafely({
        reason: "VISIBILITY_HIDDEN",
        message: "Pantalla oculta o cambio de pestaña",
        nextState: CONTROLLER_STATES.DESARMADO,
        nowMs,
        attemptRemoteStop: true,
      });
    }
  }

  function onChannelFailure({
    source = "NETWORK",
    message = "Fallo de comunicación",
    nowMs = Date.now(),
    skipRemoteStop = false,
  } = {}) {
    if (source === "API") channels.apiOnline = false;
    if (source === "WSS") channels.wsOnline = false;

    // En Modo LOCAL, los fallos de WSS/API nunca bloquean la operación local
    if (controlMode === CONTROL_MODES.LOCAL) {
      notifyState();
      return;
    }

    const wasOperational =
      state === CONTROLLER_STATES.ARMADO ||
      state === CONTROLLER_STATES.ENVIANDO ||
      deadmanHeld ||
      activeShakePulse !== null;

    if (wasOperational || state === CONTROLLER_STATES.ERROR) {
      disarmSafely({
        reason: `FAILURE_${source}`,
        message,
        nextState: CONTROLLER_STATES.ERROR,
        nowMs,
        attemptRemoteStop: !skipRemoteStop,
      });
    } else {
      lastError = message;
      notifyState();
    }
  }

  function clearError({ nowMs = Date.now() } = {}) {
    if (state === CONTROLLER_STATES.ERROR) {
      lastError = null;
      state = CONTROLLER_STATES.DESARMADO;
      emitEvent("error_cleared", { state, timestampMs: nowMs });
      notifyState();
    }
  }

  function checkTimers(nowMs = Date.now()) {
    if (activeShakePulse && activeShakePulse.endsAtMs !== null && nowMs >= activeShakePulse.endsAtMs) {
      finishShakePulse(nowMs);
    }

    if (
      running &&
      lastSampleAtMs !== null &&
      (nowMs - lastSampleAtMs) > config.sampleStaleMs &&
      (state === CONTROLLER_STATES.LOCAL ||
        state === CONTROLLER_STATES.ARMADO ||
        state === CONTROLLER_STATES.ENVIANDO)
    ) {
      disarmSafely({
        reason: "SAMPLE_TIMEOUT",
        message: "Muestras de sensor pausadas o sin señal",
        nextState: CONTROLLER_STATES.DESARMADO,
        nowMs,
        attemptRemoteStop: true,
      });
    }
  }

  /**
   * Ciclo principal determinista: recibe la evaluación de orientación y sacudida.
   */
  function actualizar({
    orientationResult = null,
    shakeResult = null,
    sensorsValid = undefined,
    isCalibrated: calibratedFlag = undefined,
    stale = false,
    nowMs = Date.now(),
  } = {}) {
    if (sensorsValid !== undefined) {
      channels.sensorsValid = Boolean(sensorsValid);
    }

    if (activeShakePulse && activeShakePulse.endsAtMs !== null && nowMs >= activeShakePulse.endsAtMs) {
      finishShakePulse(nowMs);
    }

    const cand = orientationResult?.candidate ?? null;
    if (calibratedFlag !== undefined) {
      isCalibrated = Boolean(calibratedFlag);
    } else if (cand) {
      isCalibrated = cand.reason !== "NOT_CALIBRATED";
    }

    const filtered = orientationResult?.telemetry?.filtered ?? null;
    if (filtered && Number.isFinite(filtered.beta) && Number.isFinite(filtered.gamma) && Number.isFinite(filtered.alpha)) {
      neutralDeviationDeg = Math.max(
        Math.abs(filtered.beta),
        Math.abs(filtered.gamma),
        Math.abs(filtered.alpha)
      );
    } else {
      neutralDeviationDeg = null;
    }

    const isStale = Boolean(stale || cand?.reason === "SAMPLE_STALE" || cand?.isValid === false);

    if (!isStale && cand?.isValid) {
      lastSampleAtMs = nowMs;
    }

    isNeutral = Boolean(cand && cand.isValid && cand.isNeutral === true);

    if (isStale) {
      pendingCandidate = null;
      if (
        state === CONTROLLER_STATES.LOCAL ||
        state === CONTROLLER_STATES.ARMADO ||
        state === CONTROLLER_STATES.ENVIANDO
      ) {
        disarmSafely({
          reason: "SAMPLE_INVALID_OR_STALE",
          message: "Muestra de sensor inválida o pausada",
          nextState: CONTROLLER_STATES.DESARMADO,
          nowMs,
          attemptRemoteStop: true,
        });
        return getState();
      }
      notifyState();
      return getState();
    }

    if (orientationSuspended && activeShakePulse === null && isNeutral) {
      orientationSuspended = false;
      requireNeutralRearm = false;
      emitEvent("neutral_restored", { timestampMs: nowMs });
    } else if (requireNeutralRearm && activeShakePulse === null && isNeutral) {
      requireNeutralRearm = false;
      emitEvent("neutral_restored", { timestampMs: nowMs });
    }

    const canExecuteMovement =
      running &&
      deadmanHeld &&
      (state === CONTROLLER_STATES.LOCAL ||
        (controlMode === CONTROL_MODES.REMOTO &&
          (state === CONTROLLER_STATES.ARMADO || state === CONTROLLER_STATES.ENVIANDO)));

    if (!canExecuteMovement) {
      pendingCandidate = null;
      notifyState();
      return getState();
    }

    // 1. Prioridad de sacudida vertical (si no hay pulso activo)
    if (activeShakePulse === null && shakeResult?.detected && shakeResult.candidate) {
      const shakeCode = shakeResult.candidate.physicalCode;
      const rawPulse =
        shakeResult.candidate.pulseMs !== undefined && shakeResult.candidate.pulseMs !== null
          ? Number(shakeResult.candidate.pulseMs)
          : config.shakePulseMs;
      const pulseMs = Number.isFinite(rawPulse) && rawPulse > 0 ? rawPulse : 0;
      pendingCandidate = null;
      orientationSuspended = true;
      requireNeutralRearm = true;
      activeShakePulse = {
        physicalCode: shakeCode,
        label: shakeResult.candidate.label,
        startedAtMs: nowMs,
        endsAtMs: pulseMs > 0 ? nowMs + pulseMs : null,
      };
      dispatch(shakeCode, {
        force: true,
        reason: "SHAKE_DETECTED",
        nowMs,
      });
      notifyState();
      return getState();
    }

    if (activeShakePulse !== null || orientationSuspended) {
      pendingCandidate = null;
      notifyState();
      return getState();
    }

    // 2. Evaluación de inclinación / rotación con estabilidad de 250 ms
    if (!cand) {
      notifyState();
      return getState();
    }

    if (cand.physicalCode === STOP_CODE || cand.isNeutral || cand.conflict) {
      pendingCandidate = null;
      if (lastDispatchedCode !== null && lastDispatchedCode !== STOP_CODE) {
        dispatch(STOP_CODE, {
          isEmergency: false,
          reason: cand.conflict ? "AXIS_CONFLICT" : "NEUTRAL_RETURN",
          nowMs,
        });
      } else {
        notifyState();
      }
      return getState();
    }

    if (lastDispatchedCode === cand.physicalCode) {
      pendingCandidate = null;
      notifyState();
      return getState();
    }

    if (pendingCandidate && pendingCandidate.physicalCode === cand.physicalCode) {
      if ((nowMs - pendingCandidate.sinceMs) >= config.stabilityMs) {
        pendingCandidate = null;
        dispatch(cand.physicalCode, {
          reason: "ORIENTATION_STABLE",
          nowMs,
        });
      }
    } else {
      pendingCandidate = {
        physicalCode: cand.physicalCode,
        label: cand.label,
        sinceMs: nowMs,
      };
      notifyState();
    }

    return getState();
  }

  function solicitarComandoTactil(physicalCode, { nowMs = Date.now() } = {}) {
    const code = Number(physicalCode);
    if (code === STOP_CODE) {
      return detener({ emergency: true, reason: "UI_STOP_BUTTON", nowMs });
    }

    if (controlMode === CONTROL_MODES.LOCAL) {
      return dispatch(code, {
        force: true,
        reason: "TACTILE_LOCAL",
        nowMs,
        localOnly: true,
      });
    }

    if (!channels.apiOnline || !channels.wsOnline || !channels.authenticated || !isCatalogReady() || state === CONTROLLER_STATES.ERROR) {
      emitEvent("command_blocked", {
        physicalCode: code,
        reason: "REMOTE_CHANNEL_NOT_READY",
        message: "Conecta sesión AWS + WSS para enviar mecanismos táctiles en Modo REMOTO.",
        timestampMs: nowMs,
      });
      return { dispatched: false, reason: "REMOTE_CHANNEL_NOT_READY" };
    }

    return dispatch(code, {
      force: true,
      reason: "TACTILE_REMOTE",
      nowMs,
    });
  }

  function getState() {
    const missing = getMissingArmRequirements();
    return {
      state,
      controlMode,
      running,
      deadmanHeld,
      isCalibrated,
      isNeutral,
      neutralDeviationDeg,
      requireNeutralRearm,
      orientationSuspended,
      channels: { ...channels },
      userRole,
      catalogReady: isCatalogReady(),
      canArm: missing.length === 0,
      missingArmRequirements: missing,
      armDiagnostic: getArmDiagnostic(),
      activeShakePulse: activeShakePulse ? { ...activeShakePulse } : null,
      pendingCandidate: pendingCandidate ? { ...pendingCandidate } : null,
      lastDispatchedCode,
      lastDispatchedAtMs,
      lastRequestedCommand: lastRequestedCommand ? { ...lastRequestedCommand } : null,
      lastError,
      epoch,
      pendingDispatchCount,
    };
  }

  return {
    iniciar,
    detener,
    actualizar,
    checkTimers,
    setControlMode,
    setDeadmanHeld,
    setChannels,
    setCatalog,
    setUserRole,
    setConfig,
    solicitarComandoTactil,
    onVisibilityHidden,
    onChannelFailure,
    clearError,
    getState,
  };
}
