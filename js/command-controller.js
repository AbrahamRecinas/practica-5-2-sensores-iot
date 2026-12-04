/**
 * Máquina de estados determinista y controlador de seguridad para sensores IoT.
 * Cero dependencias de DOM o APIs de navegador. Usa adaptadores inyectados.
 * Estados: DESARMADO, LOCAL, ARMADO, ENVIANDO, ERROR.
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
  sampleStaleMs: 600,
  shakePulseMs: 500,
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
  let isNeutral = false;
  let requireNeutralRearm = false;
  let orientationSuspended = false;

  let channels = {
    apiOnline: false,
    wsOnline: false,
    authenticated: false,
    sensorsValid: false,
  };

  let userRole = "LOCAL";
  // Map<codigo_fisico, { id_comando, codigo_fisico, nombre, activo, permitido_invitado, capacidad_activa, base_activa }>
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
    if (!running) missing.push("Sensores iniciados");
    if (!channels.sensorsValid) missing.push("Sensores válidos");
    if (!channels.apiOnline) missing.push("API AWS");
    if (!channels.wsOnline) missing.push("WSS");
    if (!channels.authenticated) missing.push("Sesión");
    if (!isCatalogReady()) missing.push("Catálogo");
    if (!isNeutral) missing.push("Postura neutral");
    if (requireNeutralRearm) missing.push("Retorno a neutral");
    if (state === CONTROLLER_STATES.ERROR) missing.push("Sin error activo");
    return missing;
  }

  function canArm() {
    return controlMode === CONTROL_MODES.REMOTO && getMissingArmRequirements().length === 0;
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

    // Modo REMOTO: envío real vía adaptador inyectado con control de epoch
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
          skipRemoteStop: true, // Si acaba de fallar REST en envío, no generar tormenta si fue fallo de red
          allowStopIfEmergencyChannel: err?.status && err.status >= 400 && err.status < 500,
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
      // Al terminar el pulso de 500 ms, emitir 12 · DETENER, desarmar y exigir retorno a neutral antes de rearmar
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
  // API pública requerida: iniciar, detener, actualizar + seguridad
  // ====================================================================

  function iniciar({ nowMs = Date.now() } = {}) {
    running = true;
    lastSampleAtMs = nowMs;
    pendingCandidate = null;
    activeShakePulse = null;
    orientationSuspended = false;
    lastError = null;
    if (controlMode === CONTROL_MODES.LOCAL) {
      state = CONTROLLER_STATES.LOCAL;
    } else {
      state = CONTROLLER_STATES.DESARMADO;
    }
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
    }
    pendingCandidate = null;
    activeShakePulse = null;

    if (emergency) {
      epoch += 1;
      pendingDispatchCount = 0;
      deadmanHeld = false;
      orientationSuspended = false;
      if (controlMode === CONTROL_MODES.REMOTO) {
        state = CONTROLLER_STATES.DESARMADO;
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
        state = running ? CONTROLLER_STATES.LOCAL : CONTROLLER_STATES.DESARMADO;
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

    // Cambio de modo siempre desarma e intenta 12 · DETENER por seguridad
    disarmSafely({
      reason: "MODE_CHANGED",
      message: `Cambio de modo a ${nextMode}`,
      nextState: CONTROLLER_STATES.DESARMADO,
      nowMs,
      attemptRemoteStop: controlMode === CONTROL_MODES.REMOTO,
    });

    controlMode = nextMode;
    lastDispatchedCode = null;
    if (controlMode === CONTROL_MODES.LOCAL && running) {
      state = CONTROLLER_STATES.LOCAL;
    } else {
      state = CONTROLLER_STATES.DESARMADO;
    }
    emitEvent("mode_changed", { controlMode, state, timestampMs: nowMs });
    notifyState();
    return getState();
  }

  function setDeadmanHeld(held, { nowMs = Date.now() } = {}) {
    const nextHeld = Boolean(held);
    if (!nextHeld) {
      if (deadmanHeld || state === CONTROLLER_STATES.ARMADO || state === CONTROLLER_STATES.ENVIANDO) {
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
      return { armed: false, state };
    }

    if (controlMode !== CONTROL_MODES.REMOTO) {
      emitEvent("arm_blocked", {
        missing: ["Modo REMOTO"],
        timestampMs: nowMs,
      });
      return { armed: false, missing: ["Modo REMOTO"] };
    }

    const missing = getMissingArmRequirements();
    if (missing.length > 0) {
      deadmanHeld = false;
      emitEvent("arm_blocked", { missing, timestampMs: nowMs });
      notifyState();
      return { armed: false, missing };
    }

    deadmanHeld = true;
    state = CONTROLLER_STATES.ARMADO;
    lastDispatchedCode = null;
    pendingCandidate = null;
    emitEvent("armed", { timestampMs: nowMs });
    notifyState();
    return { armed: true, missing: [] };
  }

  function setChannels(patch = {}, { nowMs = Date.now() } = {}) {
    const prev = { ...channels };
    channels = {
      apiOnline: patch.apiOnline !== undefined ? Boolean(patch.apiOnline) : channels.apiOnline,
      wsOnline: patch.wsOnline !== undefined ? Boolean(patch.wsOnline) : channels.wsOnline,
      authenticated: patch.authenticated !== undefined ? Boolean(patch.authenticated) : channels.authenticated,
      sensorsValid: patch.sensorsValid !== undefined ? Boolean(patch.sensorsValid) : channels.sensorsValid,
    };

    const lostCritical =
      (prev.apiOnline && !channels.apiOnline) ||
      (prev.wsOnline && !channels.wsOnline) ||
      (prev.authenticated && !channels.authenticated) ||
      (prev.sensorsValid && !channels.sensorsValid);

    if (lostCritical && (state === CONTROLLER_STATES.ARMADO || state === CONTROLLER_STATES.ENVIANDO)) {
      disarmSafely({
        reason: "CHANNEL_LOST",
        message: "Se perdió un canal obligatorio (API/WSS/Sesión/Sensores)",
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
      state = controlMode === CONTROL_MODES.LOCAL && running
        ? CONTROLLER_STATES.LOCAL
        : CONTROLLER_STATES.DESARMADO;
      emitEvent("error_cleared", { state, timestampMs: nowMs });
      notifyState();
    }
  }

  function checkTimers(nowMs = Date.now()) {
    if (activeShakePulse && nowMs >= activeShakePulse.endsAtMs) {
      finishShakePulse(nowMs);
    }

    if (
      running &&
      lastSampleAtMs !== null &&
      (nowMs - lastSampleAtMs) > config.sampleStaleMs &&
      (state === CONTROLLER_STATES.ARMADO || state === CONTROLLER_STATES.ENVIANDO)
    ) {
      disarmSafely({
        reason: "SAMPLE_TIMEOUT",
        message: "Muestras de sensor atrasadas o sin señal",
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
    stale = false,
    nowMs = Date.now(),
  } = {}) {
    if (sensorsValid !== undefined) {
      channels.sensorsValid = Boolean(sensorsValid);
    }

    if (activeShakePulse && nowMs >= activeShakePulse.endsAtMs) {
      finishShakePulse(nowMs);
    }

    const cand = orientationResult?.candidate ?? null;
    const isStale = Boolean(stale || cand?.reason === "SAMPLE_STALE" || cand?.isValid === false);

    if (!isStale && cand?.isValid) {
      lastSampleAtMs = nowMs;
    }

    isNeutral = Boolean(cand && cand.isValid && cand.isNeutral === true);

    if (isStale) {
      pendingCandidate = null;
      if (state === CONTROLLER_STATES.ARMADO || state === CONTROLLER_STATES.ENVIANDO) {
        disarmSafely({
          reason: "SAMPLE_INVALID_OR_STALE",
          message: "Muestra de sensor inválida o atrasada",
          nextState: CONTROLLER_STATES.DESARMADO,
          nowMs,
          attemptRemoteStop: true,
        });
        return getState();
      }
      if (state === CONTROLLER_STATES.LOCAL && lastDispatchedCode !== null && lastDispatchedCode !== STOP_CODE) {
        dispatch(STOP_CODE, { isEmergency: true, reason: "SAMPLE_INVALID_OR_STALE", nowMs, localOnly: true });
      }
      notifyState();
      return getState();
    }

    // Si estaba suspendida la orientación tras una sacudida, exigir retorno a neutral para reactivar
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
      (state === CONTROLLER_STATES.LOCAL ||
        (controlMode === CONTROL_MODES.REMOTO &&
          deadmanHeld &&
          (state === CONTROLLER_STATES.ARMADO || state === CONTROLLER_STATES.ENVIANDO)));

    if (!canExecuteMovement) {
      pendingCandidate = null;
      notifyState();
      return getState();
    }

    // 1. Prioridad de sacudida vertical (si no hay pulso activo)
    if (activeShakePulse === null && shakeResult?.detected && shakeResult.candidate) {
      const shakeCode = shakeResult.candidate.physicalCode;
      const pulseMs = Number(shakeResult.candidate.pulseMs || config.shakePulseMs);
      pendingCandidate = null;
      orientationSuspended = true;
      requireNeutralRearm = true;
      activeShakePulse = {
        physicalCode: shakeCode,
        label: shakeResult.candidate.label,
        startedAtMs: nowMs,
        endsAtMs: nowMs + pulseMs,
      };
      dispatch(shakeCode, {
        force: true,
        reason: "SHAKE_DETECTED",
        nowMs,
      });
      notifyState();
      return getState();
    }

    // Si hay un pulso de sacudida activo o suspensión hasta volver a neutral, ignorar inclinación/rotación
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
      if (!running) {
        state = CONTROLLER_STATES.LOCAL;
      }
      return dispatch(code, {
        force: true,
        reason: "TACTILE_LOCAL",
        nowMs,
        localOnly: true,
      });
    }

    if (state !== CONTROLLER_STATES.ARMADO && state !== CONTROLLER_STATES.ENVIANDO) {
      emitEvent("command_blocked", {
        physicalCode: code,
        reason: "NOT_ARMED",
        message: "Mantén presionada la habilitación mantenida (en neutral) para enviar comandos reales.",
        timestampMs: nowMs,
      });
      return { dispatched: false, reason: "NOT_ARMED" };
    }

    return dispatch(code, {
      force: true,
      reason: "TACTILE_REMOTE",
      nowMs,
    });
  }

  function getState() {
    return {
      state,
      controlMode,
      running,
      deadmanHeld,
      isNeutral,
      requireNeutralRearm,
      orientationSuspended,
      channels: { ...channels },
      userRole,
      catalogReady: isCatalogReady(),
      canArm: canArm(),
      missingArmRequirements: getMissingArmRequirements(),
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
