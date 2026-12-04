/**
 * Orquestador principal de la Práctica 5.2 (Electrónica Sensorial IoT).
 * Integra sensor-manager, motores puros (orientación y sacudida), command-controller,
 * api-client, ws-client, simulador local de escritorio y exporta createControlCommandAdapter
 * para reutilización directa en CONTROL (4.1) sin duplicar contratos.
 */

import { APP_CONFIG, MOD_GRUA_12F_REFERENCE } from "./config.js";
import { createApiClient } from "./api-client.js";
import { createWsClient, correlateWsWithHttp } from "./ws-client.js";
import { createSensorManager } from "./sensor-manager.js";
import {
  createInitialOrientationState,
  createNeutralCalibration,
  evaluateOrientation,
} from "./orientation-engine.js";
import {
  createInitialShakeState,
  evaluateShake,
} from "./shake-engine.js";
import {
  CONTROL_MODES,
  createCommandController,
} from "./command-controller.js";
import { createUi } from "./ui.js";

/**
 * Adaptador de comandos reutilizable en CONTROL (4.1) junto a Joystick y 5.1 (Visión)
 * sin duplicar contratos REST/WSS.
 */
export function createControlCommandAdapter({
  apiClient,
  getVehicleId,
  onHttpAccepted = null,
  onHttpError = null,
}) {
  return async function dispatchCommand({
    physicalCode,
    idComando,
    nombre,
    mode,
    isEmergency,
  }) {
    if (mode !== CONTROL_MODES.REMOTO) {
      return {
        simulated: true,
        codigo_fisico: physicalCode,
        nombre,
      };
    }

    const vehicleId = typeof getVehicleId === "function" ? getVehicleId() : 1;
    try {
      const response = await apiClient.sendMovement(vehicleId, idComando, Boolean(isEmergency));
      if (typeof onHttpAccepted === "function") {
        onHttpAccepted({
          physicalCode,
          idComando,
          nombre,
          response,
          acceptedAtMs: Date.now(),
        });
      }
      return response;
    } catch (err) {
      if (typeof onHttpError === "function") {
        onHttpError(err, { physicalCode, idComando, nombre });
      }
      throw err;
    }
  };
}

function vibrateFeedback(pattern) {
  if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
    try {
      navigator.vibrate(pattern);
    } catch {
      // noop
    }
  }
}

function initApp() {
  const ui = createUi();
  ui.renderMappingTable();

  let currentUser = null;
  let vehicleId = APP_CONFIG.defaultVehicleId;
  let activeCatalog = [...MOD_GRUA_12F_REFERENCE];
  let catalogSource = "Catálogo base";
  let lastHttpAccepted = null;

  let calibration = null;
  let autoCalibrated = false;
  let orientationState = createInitialOrientationState();
  let shakeState = createInitialShakeState();
  let latestOrientationSample = null;
  let latestLinearAccel = { x: 0, y: 0, z: 0 };
  let latestAccelSource = "unavailable";
  let latestAccelSourceLabel = "No fiable";
  let latestGravityReliable = false;
  let latestOrientationResult = null;
  let latestShakeResult = null;

  let simulatorEnabled = false;
  let simulatorTimer = null;

  let orientationConfig = { ...APP_CONFIG.orientationDefaults };
  let shakeConfig = { ...APP_CONFIG.shakeDefaults };
  let controllerConfig = { ...APP_CONFIG.controllerDefaults };

  const apiClient = createApiClient({
    baseUrl: APP_CONFIG.apiBaseUrl,
    timeoutMs: APP_CONFIG.httpTimeoutMs,
    onAuthExpired: (code) => {
      ui.appendLog("error", `Sesión expirada o rechazada (${code}). Desarmando por seguridad.`);
      controller.onChannelFailure({ source: "AUTH", message: `Sesión inválida (${code})` });
      handleLogoutCleanup();
    },
  });

  const wsClient = createWsClient({
    wsBaseUrl: APP_CONFIG.wsBaseUrl,
    pathTemplate: APP_CONFIG.wsPathTemplate,
    tokenQueryParam: APP_CONFIG.wsTokenQueryParam,
    heartbeatMs: APP_CONFIG.wsHeartbeatMs,
    maxReconnectAttempts: APP_CONFIG.wsReconnectMaxAttempts,
    reconnectBaseMs: APP_CONFIG.wsReconnectBaseMs,
    reconnectMaxMs: APP_CONFIG.wsReconnectMaxMs,
    onStatusChange: ({ status, connected, detail, diagnostics }) => {
      ui.updateWsBadge(status, detail, diagnostics);
      controller.setChannels({ wsOnline: connected });
    },
    onMessageEvent: (evt) => {
      if (evt.eventType === "PONG") return;

      if (evt.eventType === "COMANDOS_ACTUALIZADOS" && Array.isArray(evt.raw?.comandos)) {
        activeCatalog = evt.raw.comandos;
        controller.setCatalog(activeCatalog);
        ui.renderTactileButtons(activeCatalog, currentUser?.rol || "LOCAL", (cf) => {
          controller.solicitarComandoTactil(cf);
        });
        ui.appendLog("info", "Catálogo de comandos actualizado en vivo por WSS.");
        return;
      }

      if (evt.eventType === "ACCESO_REVOCADO") {
        ui.appendLog("error", `Acceso WSS revocado: ${evt.raw?.motivo || "Sin motivo"}`);
        controller.onChannelFailure({ source: "WSS", message: "Acceso revocado por servidor" });
        return;
      }

      const corr = correlateWsWithHttp(evt, lastHttpAccepted);
      const corrLabel = corr.correlated ? ` [correlacionado por ${corr.matchBy}]` : "";
      const hwLabel = evt.hardwareConfirmed
        ? "Confirmación física hardware"
        : "Evento AWS (no confirma ESP8266)";
      const codeStr = evt.codigoFisico !== null ? ` · Cód. ${evt.codigoFisico}` : "";

      ui.updateStages({
        wssText: `${evt.eventType}${codeStr} (${hwLabel})`,
      });
      ui.appendLog("info", `WSS ${evt.eventType}${codeStr} (${evt.nombre}) · ${hwLabel}${corrLabel}`);
    },
    onUnexpectedClose: ({ code, diagnostic }) => {
      controller.onChannelFailure({
        source: "WSS",
        message: diagnostic || `WebSocket cerrado (${code})`,
      });
    },
    onLog: (level, msg) => ui.appendLog(level, msg),
  });

  const commandAdapter = createControlCommandAdapter({
    apiClient,
    getVehicleId: () => vehicleId,
    onHttpAccepted: ({ physicalCode, idComando, nombre, response, acceptedAtMs }) => {
      lastHttpAccepted = {
        codigoFisico: Number(response?.codigo_fisico ?? physicalCode),
        idComando: Number(response?.id_comando ?? idComando),
        idHistorial: response?.id_historial ?? null,
        acceptedAtMs,
      };
      const histLabel = lastHttpAccepted.idHistorial ? ` #${lastHttpAccepted.idHistorial}` : "";
      ui.updateStages({
        httpText: `200 OK · ${lastHttpAccepted.codigoFisico}${histLabel}`,
      });
      ui.appendLog("success", `HTTP OK: ${lastHttpAccepted.codigoFisico} · ${nombre}${histLabel}`);
    },
    onHttpError: (err, { physicalCode, nombre }) => {
      ui.updateStages({
        httpText: `Error ${err?.status || "red"} · ${physicalCode}`,
      });
      ui.appendLog("error", `Error REST (${physicalCode} · ${nombre}): ${err?.message || "Fallo"}`);
    },
  });

  const controller = createCommandController({
    ...controllerConfig,
    onDispatchCommand: commandAdapter,
    onStateChange: (ctrlState) => {
      ui.updateControllerState(ctrlState);
      renderVisualizerFrame();
    },
    onEvent: (evt) => {
      switch (evt.type) {
        case "command_requested":
          ui.updateStages({
            requestedText: `${evt.physicalCode} · ${evt.nombre}`,
          });
          if (evt.mode === CONTROL_MODES.LOCAL) {
            ui.updateStages({
              httpText: "Modo LOCAL (sin envío)",
            });
            ui.appendLog("success", `[LOCAL] Comando: ${evt.physicalCode} · ${evt.nombre}`);
          }
          break;
        case "arm_blocked":
          vibrateFeedback([20, 40, 20]);
          ui.appendLog("warn", `No armó: ${evt.diagnostic || (evt.missing || []).join(", ")}.`);
          break;
        case "armed":
          vibrateFeedback(20);
          ui.appendLog("success", `Habilitación activa (${evt.state} · ${evt.controlMode}).`);
          break;
        case "disarmed":
          ui.appendLog("warn", `Desarmado (${evt.reason}): ${evt.message || ""}`);
          break;
        case "stop_skipped_no_channel":
          ui.appendLog("warn", "Desarme local completado; sin canal API/sesión para 12 · DETENER remoto.");
          break;
        case "shake_pulse_completed":
          vibrateFeedback([20, 40, 20]);
          ui.appendLog("info", `Pulso sacudida (${evt.physicalCode}) completado → 12 · DETENER. Vuelve a neutral para rearmar.`);
          break;
        case "neutral_restored":
          ui.appendLog("info", "Postura neutral restablecida.");
          break;
        case "command_blocked":
          vibrateFeedback([20, 40, 20]);
          ui.appendLog("warn", evt.message || `Comando ${evt.physicalCode} bloqueado (${evt.reason}).`);
          break;
        case "late_response_ignored":
          ui.appendLog("warn", `Respuesta HTTP tardía ignorada (epoch ${evt.dispatchEpoch} ≠ ${evt.currentEpoch}).`);
          break;
        default:
          break;
      }
    },
  });

  controller.setCatalog(activeCatalog);
  controller.setUserRole("LOCAL");
  ui.updateControllerState(controller.getState());
  ui.renderTactileButtons(activeCatalog, "LOCAL", (cf) => controller.solicitarComandoTactil(cf));

  function processSample({
    orientation = null,
    hasMotion = false,
    linearAccel = null,
    gravityReliable = false,
    accelSource = latestAccelSource,
    accelSourceLabel = latestAccelSourceLabel,
    screenAngle = 0,
    timestampMs = performance.now(),
    stale = false,
  }) {
    if (orientation) {
      latestOrientationSample = { ...orientation, screenAngle, timestampMs, stale };
      if (!calibration) {
        calibration = createNeutralCalibration(latestOrientationSample, orientationConfig);
        autoCalibrated = Boolean(calibration);
        ui.updateCalibrationSummary(calibration, autoCalibrated);
        if (calibration) {
          ui.appendLog("info", "Calibración automática inicial capturada; pulsa Calibrar para reajustar.");
        }
      }

      latestOrientationResult = evaluateOrientation(
        latestOrientationSample,
        calibration,
        orientationConfig,
        orientationState
      );
      orientationState = latestOrientationResult.state;
    }

    let currentShakeResult = null;
    if (hasMotion) {
      latestLinearAccel = linearAccel || { x: 0, y: 0, z: 0 };
      latestAccelSource = accelSource;
      latestAccelSourceLabel = accelSourceLabel;
      latestGravityReliable = gravityReliable;

      latestShakeResult = evaluateShake(
        {
          linearAccel,
          orientation: latestOrientationSample,
          gravityReliable,
          timestampMs,
          stale,
        },
        shakeConfig,
        shakeState
      );
      shakeState = latestShakeResult.state;
      currentShakeResult = latestShakeResult;
    }

    const cand = latestOrientationResult?.candidate;
    const shakeCand = currentShakeResult?.detected ? currentShakeResult.candidate : null;
    if (shakeCand) {
      ui.updateStages({
        gestureText: `SACUDIDA ${shakeCand.direction} (${shakeCand.physicalCode})`,
      });
      if (!controller.getState().deadmanHeld) {
        ui.appendLog(
          "warn",
          `Sacudida ${shakeCand.direction} detectada (Z=${currentShakeResult.telemetry.azWorld.toFixed(1)} m/s²): mantén presionado MANTENER PARA MOVER para enviarla.`
        );
      }
    } else if (cand) {
      const reasonTag = cand.conflict ? " [Conflicto]" : cand.isNeutral ? " [Neutral]" : "";
      ui.updateStages({
        gestureText: `${cand.physicalCode} · ${cand.label}${reasonTag}`,
      });
    }

    controller.actualizar({
      orientationResult: latestOrientationResult,
      shakeResult: currentShakeResult,
      sensorsValid: Boolean(latestOrientationSample && !stale),
      isCalibrated: Boolean(calibration),
      stale,
      nowMs: Date.now(),
    });

    ui.updateTelemetryReadings({
      orientationResult: latestOrientationResult,
      shakeResult: latestShakeResult,
      linearAccel: latestLinearAccel,
      accelSource: latestAccelSource,
      accelSourceLabel: latestAccelSourceLabel,
      gravityReliable: latestGravityReliable,
      screenAngle,
    });
    renderVisualizerFrame();
  }

  function renderVisualizerFrame() {
    ui.drawVisualizer({
      orientationResult: latestOrientationResult,
      shakeResult: latestShakeResult,
      calibration,
      thresholds: {
        tractionDeadzoneDeg: orientationConfig.tractionDeadzoneDeg,
        cabinDeadzoneDeg: orientationConfig.cabinDeadzoneDeg,
        shakeThresholdMs2: shakeConfig.thresholdMs2,
      },
      controllerState: controller.getState(),
    });
  }

  const sensorManager = createSensorManager({
    sampleStaleMs: controllerConfig.sampleStaleMs,
    desktopDetectMs: controllerConfig.desktopDetectMs,
    onSample: (sample) => {
      if (sample.type === "orientation") {
        if (simulatorEnabled) {
          stopDesktopSimulator({ silent: true });
          ui.appendLog("info", "Sensores físicos detectados: simulador de escritorio desactivado.");
        }
        processSample({
          orientation: sample.orientation,
          hasMotion: false,
          screenAngle: sample.screenAngle,
          timestampMs: sample.timestampMs,
          stale: false,
        });
      } else if (sample.type === "motion") {
        processSample({
          orientation: null,
          hasMotion: true,
          linearAccel: sample.linearAccel,
          gravityReliable: sample.gravityReliable,
          accelSource: sample.accelSource,
          accelSourceLabel: sample.accelSourceLabel,
          screenAngle: sample.screenAngle,
          timestampMs: sample.timestampMs,
          stale: false,
        });
      }
    },
    onStale: () => {
      controller.actualizar({
        orientationResult: evaluateOrientation(
          { stale: true },
          calibration,
          orientationConfig,
          orientationState
        ),
        sensorsValid: false,
        isCalibrated: Boolean(calibration),
        stale: true,
        nowMs: Date.now(),
      });
    },
    onStatusChange: ({ status, detail, desktopFallbackSuggested }) => {
      ui.updateSensorsBadge(status, detail);
      if (desktopFallbackSuggested && !simulatorEnabled) {
        ui.el.desktopSimulatorCard?.classList.add("border-info");
      }
    },
    onLog: (level, msg) => ui.appendLog(level, msg),
  });

  setInterval(() => {
    controller.checkTimers(Date.now());
  }, 50);

  // ====================================================================
  // Simulador local exclusivo de escritorio
  // ====================================================================
  function readSimulatorSample() {
    return {
      alpha: Number(ui.el.simAlpha?.value ?? 0),
      beta: Number(ui.el.simBeta?.value ?? 30),
      gamma: Number(ui.el.simGamma?.value ?? 0),
      screenAngle: Number(ui.el.simScreenAngle?.value ?? 0),
    };
  }

  function updateSimulatorLabels() {
    const s = readSimulatorSample();
    if (ui.el.simAlphaLabel) ui.el.simAlphaLabel.textContent = `${s.alpha}°`;
    if (ui.el.simBetaLabel) ui.el.simBetaLabel.textContent = `${s.beta}°`;
    if (ui.el.simGammaLabel) ui.el.simGammaLabel.textContent = `${s.gamma}°`;
  }

  function startDesktopSimulator() {
    if (sensorManager.hasValidHardwareSamples()) {
      ui.appendLog("warn", "Ya hay sensores físicos activos; el simulador solo aplica en escritorio.");
      return;
    }
    if (simulatorEnabled) {
      stopDesktopSimulator();
      return;
    }
    sensorManager.desactivar();
    if (ui.el.btnSensorsToggle) ui.el.btnSensorsToggle.textContent = "Sensores";
    simulatorEnabled = true;
    if (ui.el.btnSimEnable) ui.el.btnSimEnable.textContent = "Detener flujo simulado";
    ui.updateSensorsBadge("simulated", "Simulación local");
    controller.iniciar();

    const tick = () => {
      if (!simulatorEnabled) return;
      const sim = readSimulatorSample();
      processSample({
        orientation: { alpha: sim.alpha, beta: sim.beta, gamma: sim.gamma },
        hasMotion: true,
        linearAccel: { x: 0, y: 0, z: 0 },
        gravityReliable: true,
        accelSource: "simulated",
        accelSourceLabel: "Simulada",
        screenAngle: sim.screenAngle,
        timestampMs: performance.now(),
        stale: false,
      });
    };
    tick();
    simulatorTimer = setInterval(tick, 80);
    ui.appendLog("info", "Flujo de simulación local activado (solo escritorio).");
  }

  function stopDesktopSimulator({ silent = false } = {}) {
    if (!simulatorEnabled) return;
    simulatorEnabled = false;
    if (simulatorTimer !== null) {
      clearInterval(simulatorTimer);
      simulatorTimer = null;
    }
    if (ui.el.btnSimEnable) ui.el.btnSimEnable.textContent = "Activar flujo simulado";
    if (!silent) {
      controller.detener({ emergency: true, stopSensors: true, reason: "SIM_STOPPED" });
      ui.updateSensorsBadge("inactive");
      ui.appendLog("info", "Flujo de simulación local detenido.");
    }
  }

  function computeDeviceAccelForWorldZ(betaDeg, gammaDeg, azWorld) {
    const b = (betaDeg * Math.PI) / 180;
    const g = (gammaDeg * Math.PI) / 180;
    return {
      x: azWorld * (-Math.cos(b) * Math.sin(g)),
      y: azWorld * Math.sin(b),
      z: azWorld * (Math.cos(b) * Math.cos(g)),
    };
  }

  function triggerSimulatedShake(direction) {
    if (!simulatorEnabled) {
      startDesktopSimulator();
    }
    const sim = readSimulatorSample();
    const peak = direction === "UP" ? 7.5 : -7.5;
    const brake = direction === "UP" ? -5.0 : 5.0;
    const baseTs = performance.now();

    processSample({
      orientation: { alpha: sim.alpha, beta: sim.beta, gamma: sim.gamma },
      hasMotion: true,
      linearAccel: computeDeviceAccelForWorldZ(sim.beta, sim.gamma, peak),
      gravityReliable: true,
      accelSource: "simulated",
      accelSourceLabel: "Simulada",
      screenAngle: sim.screenAngle,
      timestampMs: baseTs,
    });

    setTimeout(() => {
      if (!simulatorEnabled) return;
      processSample({
        orientation: { alpha: sim.alpha, beta: sim.beta, gamma: sim.gamma },
        hasMotion: true,
        linearAccel: computeDeviceAccelForWorldZ(sim.beta, sim.gamma, brake),
        gravityReliable: true,
        accelSource: "simulated",
        accelSourceLabel: "Simulada",
        screenAngle: sim.screenAngle,
        timestampMs: baseTs + 160,
      });
    }, 160);
  }

  function triggerIsolatedBrakeTest() {
    if (!simulatorEnabled) {
      startDesktopSimulator();
    }
    const sim = readSimulatorSample();
    processSample({
      orientation: { alpha: sim.alpha, beta: sim.beta, gamma: sim.gamma },
      hasMotion: true,
      linearAccel: computeDeviceAccelForWorldZ(sim.beta, sim.gamma, -2.0),
      gravityReliable: true,
      accelSource: "simulated",
      accelSourceLabel: "Simulada",
      screenAngle: sim.screenAngle,
      timestampMs: performance.now(),
    });
    ui.appendLog("info", "Pulso bajo umbral (-2.0 m/s²) inyectado: no dispara comando.");
  }

  // ====================================================================
  // Salud API / RDS, Sesión y Catálogo Real + WSS
  // ====================================================================
  async function verifyHealth() {
    try {
      const data = await apiClient.checkHealth();
      const apiOnline = data?.status === "ok" || data?.api === "online";
      const rdsStatus = data?.rds?.status || "unverified";
      const latencyMs = data?.rds?.latency_ms ?? null;

      ui.updateHealthBadges({ apiOnline, rdsStatus, latencyMs });
      controller.setChannels({ apiOnline });
    } catch (err) {
      ui.updateHealthBadges({ apiOnline: false, rdsStatus: "unverified" });
      controller.setChannels({ apiOnline: false });
      ui.appendLog("warn", `Fallo al verificar /api/health: ${err?.message || "Sin red"}`);
    }
  }

  function getSelectedVehicleId() {
    const raw = ui.el.selectVehicle?.value;
    const parsed = Number(raw);
    return Number.isInteger(parsed) && parsed >= 1 ? parsed : (vehicleId || APP_CONFIG.defaultVehicleId);
  }

  function connectWssNow() {
    vehicleId = getSelectedVehicleId();
    const customPath = ui.el.inputWsPath?.value?.trim() || APP_CONFIG.wsPathTemplate;
    wsClient.connect({
      vehicleId,
      token: apiClient.getAccessToken(),
      customPath,
    });
  }

  async function loadVehicleCatalogAndConnectWs() {
    vehicleId = getSelectedVehicleId();

    try {
      const cmds = await apiClient.getVehicleCommands(vehicleId);
      activeCatalog = cmds;
      catalogSource = "Catálogo AWS";
      controller.setCatalog(activeCatalog);
      controller.setUserRole(currentUser?.rol || "USUARIO");
      ui.renderTactileButtons(activeCatalog, currentUser?.rol || "USUARIO", (cf) => {
        controller.solicitarComandoTactil(cf);
      });
      ui.updateSessionUi({ user: currentUser, catalogSource });
      ui.appendLog("success", `Catálogo real cargado para unidad #${vehicleId} (${cmds.length} entradas).`);
    } catch (err) {
      ui.appendLog("error", `No se pudo cargar catálogo de unidad #${vehicleId}: ${err?.message || "Error"}`);
    }

    connectWssNow();
  }

  async function loadVehiclesAndAutoSelect() {
    let vehicles = [];
    try {
      vehicles = await apiClient.getVehicles();
    } catch (err) {
      ui.appendLog("warn", `No se pudo listar /api/vehiculos/: ${err?.message || "Error"}; usando unidad #${vehicleId}.`);
    }

    if (Array.isArray(vehicles) && vehicles.length > 0) {
      const preferred =
        vehicles.length === 1
          ? vehicles[0]
          : vehicles.find((v) => Number(v.id_vehiculo) === 1) ||
            vehicles.find((v) => v.activo !== false && v.activo !== 0) ||
            vehicles[0];
      vehicleId = Number(preferred.id_vehiculo);
      ui.renderVehicleOptions(vehicles, vehicleId);
      ui.appendLog("info", `Vehículos disponibles: ${vehicles.length}. Seleccionado #${vehicleId} (${preferred.nombre}).`);
    } else {
      vehicleId = APP_CONFIG.defaultVehicleId;
      ui.renderVehicleOptions([], vehicleId);
    }

    await loadVehicleCatalogAndConnectWs();
  }

  function handleLogoutCleanup() {
    wsClient.disconnect();
    apiClient.clearTokens();
    currentUser = null;
    vehicleId = APP_CONFIG.defaultVehicleId;
    activeCatalog = [...MOD_GRUA_12F_REFERENCE];
    catalogSource = "Catálogo base";
    controller.setChannels({ authenticated: false, wsOnline: false });
    controller.setCatalog(activeCatalog);
    controller.setUserRole("LOCAL");
    ui.renderVehicleOptions([], vehicleId);
    ui.renderTactileButtons(activeCatalog, "LOCAL", (cf) => controller.solicitarComandoTactil(cf));
    ui.updateSessionUi({ user: null, catalogSource });
  }

  // ====================================================================
  // Eventos UI y blindaje táctil del botón mantenido
  // ====================================================================
  ui.el.btnSensorsToggle?.addEventListener("click", async () => {
    if (sensorManager.isActive()) {
      sensorManager.desactivar();
      controller.detener({ emergency: true, stopSensors: true, reason: "SENSORS_DEACTIVATED" });
      ui.el.btnSensorsToggle.textContent = "Sensores";
      return;
    }

    stopDesktopSimulator({ silent: true });
    const res = await sensorManager.activar();
    if (res.ok) {
      ui.el.btnSensorsToggle.textContent = "Sensores ON";
      controller.iniciar();
    } else if (res.reason === "API_UNSUPPORTED" || res.reason === "INSECURE_CONTEXT") {
      if (window.innerWidth < 992) {
        ui.openOffcanvas(ui.el.cockpitDrawer);
      } else {
        ui.openTab(ui.el.tabBtnSimulator);
      }
    }
  });

  ui.el.btnOpenMechanisms?.addEventListener("click", () => {
    ui.openMechanisms(window.innerWidth < 992);
  });

  ui.el.btnCalibrate?.addEventListener("click", () => {
    const sample = latestOrientationSample || (simulatorEnabled ? readSimulatorSample() : null);
    if (!sample) {
      ui.appendLog("warn", "Activa los sensores o el simulador antes de calibrar neutral.");
      return;
    }
    calibration = createNeutralCalibration(sample, orientationConfig);
    autoCalibrated = false;
    orientationState = createInitialOrientationState();
    ui.updateCalibrationSummary(calibration, false);
    processSample({
      orientation: sample,
      screenAngle: sample.screenAngle ?? sensorManager.getScreenAngle(),
      timestampMs: performance.now(),
    });
    vibrateFeedback(15);
    ui.appendLog("success", "Postura neutral calibrada manualmente.");
  });

  ui.el.btnModeLocal?.addEventListener("click", () => {
    controller.setControlMode(CONTROL_MODES.LOCAL);
  });

  ui.el.btnModeRemote?.addEventListener("click", () => {
    controller.setControlMode(CONTROL_MODES.REMOTO);
  });

  function bindHoldButton(btnEl, { onEngage, onRelease }) {
    if (!btnEl) return;
    let activePointerId = null;
    let activeTouchFallback = false;

    const blockBrowserLongPress = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
    };
    btnEl.addEventListener("contextmenu", blockBrowserLongPress);
    btnEl.addEventListener("dragstart", blockBrowserLongPress);
    btnEl.addEventListener("selectstart", blockBrowserLongPress);

    const release = () => {
      if (activePointerId === null && !activeTouchFallback) return;
      activePointerId = null;
      activeTouchFallback = false;
      onRelease();
    };

    btnEl.addEventListener("pointerdown", (event) => {
      if (event.button !== undefined && event.button !== 0 && event.pointerType === "mouse") return;
      event.preventDefault();
      if (activePointerId !== null) return;
      activePointerId = event.pointerId;
      activeTouchFallback = false;
      try {
        btnEl.setPointerCapture(event.pointerId);
      } catch {
        // Algunos navegadores móviles no soportan Pointer Capture en ciertos elementos
      }
      onEngage();
    });

    btnEl.addEventListener("pointerup", (event) => {
      if (activePointerId !== event.pointerId) return;
      event.preventDefault();
      release();
    });

    btnEl.addEventListener("pointercancel", (event) => {
      if (activePointerId !== event.pointerId) return;
      release();
    });

    btnEl.addEventListener("lostpointercapture", (event) => {
      if (activePointerId !== event.pointerId) return;
      release();
    });

    btnEl.addEventListener(
      "touchstart",
      (event) => {
        event.preventDefault();
        if (activePointerId !== null || activeTouchFallback) return;
        activeTouchFallback = true;
        onEngage();
      },
      { passive: false }
    );

    btnEl.addEventListener("touchend", () => {
      if (!activeTouchFallback) return;
      release();
    });

    btnEl.addEventListener("touchcancel", () => {
      if (!activeTouchFallback) return;
      release();
    });

    window.addEventListener("blur", release);
  }

  // Blindaje estricto del botón de habilitación mantenida (hombre muerto)
  bindHoldButton(ui.el.btnDeadman, {
    onEngage: () => controller.setDeadmanHeld(true),
    onRelease: () => controller.setDeadmanHeld(false),
  });

  // Controles directos rápidos de Pala: mantener para subir (5) o bajar (6), soltar -> 12 · DETENER
  function bindPalaHold(btnEl, physicalCode, label) {
    let engaged = false;
    bindHoldButton(btnEl, {
      onEngage: () => {
        const res = controller.solicitarComandoTactil(physicalCode);
        if (res?.dispatched) {
          engaged = true;
          btnEl?.classList.add("is-active");
          vibrateFeedback(15);
          ui.updateStages({ gestureText: `Botón ${label}` });
        }
      },
      onRelease: () => {
        btnEl?.classList.remove("is-active");
        if (engaged) {
          engaged = false;
          controller.detener({ emergency: false, reason: "PALA_RELEASED" });
        }
      },
    });
  }

  bindPalaHold(ui.el.btnPalaUp, 5, "Subir pala (5)");
  bindPalaHold(ui.el.btnPalaDown, 6, "Bajar pala (6)");

  ui.el.btnEmergencyStop?.addEventListener("click", () => {
    vibrateFeedback([20, 40, 20]);
    controller.detener({ emergency: true, reason: "UI_STOP_BUTTON" });
  });

  document.addEventListener("keydown", (event) => {
    const tag = event.target?.tagName;
    const isInput = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
    if (event.code === "Escape" || (event.code === "Space" && !isInput)) {
      event.preventDefault();
      vibrateFeedback([20, 40, 20]);
      controller.detener({ emergency: true, reason: `KEY_${event.code.toUpperCase()}` });
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      controller.onVisibilityHidden();
    }
  });

  window.addEventListener("pagehide", () => {
    controller.onVisibilityHidden();
    sensorManager.desactivar();
    wsClient.disconnect({ silent: true });
  });

  // Conexión, login y WSS
  ui.el.loginForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const email = ui.el.inputEmail?.value?.trim() || "";
    const password = ui.el.inputPassword?.value || "";
    if (!email || !password) return;

    ui.el.btnLogin.disabled = true;
    try {
      const tokenRes = await apiClient.login(email, password);
      currentUser = tokenRes.usuario;
      if (ui.el.inputPassword) ui.el.inputPassword.value = "";
      controller.setChannels({ authenticated: true });
      ui.updateSessionUi({ user: currentUser, catalogSource });
      ui.appendLog(
        "success",
        `Login OK · Campo token: '${tokenRes.tokenField}' · Usuario: ${currentUser.nombre} (${currentUser.rol})`
      );
      await loadVehiclesAndAutoSelect();
    } catch (err) {
      ui.appendLog("error", `Error de login AWS: ${err?.message || "Credenciales inválidas"}`);
    } finally {
      ui.el.btnLogin.disabled = false;
    }
  });

  ui.el.selectVehicle?.addEventListener("change", async () => {
    const nextId = getSelectedVehicleId();
    if (nextId === vehicleId) return;

    const st = controller.getState();
    const wasArmed = st.state === "ARMADO" || st.state === "ENVIANDO" || st.deadmanHeld;
    controller.detener({ emergency: wasArmed, reason: "VEHICLE_CHANGED" });

    vehicleId = nextId;
    if (ui.el.headerVehicleBadge) {
      ui.el.headerVehicleBadge.textContent = `MOD-GRUA-12F · #${vehicleId}`;
    }
    ui.appendLog("info", `Vehículo cambiado a #${vehicleId}.`);

    if (apiClient.getAccessToken()) {
      await loadVehicleCatalogAndConnectWs();
    }
  });

  ui.el.btnLogout?.addEventListener("click", async () => {
    controller.detener({ emergency: true, reason: "LOGOUT" });
    try {
      await apiClient.logout();
    } catch {
      // noop
    }
    handleLogoutCleanup();
    ui.appendLog("info", "Sesión cerrada y tokens revocados.");
  });

  ui.el.btnHealthCheck?.addEventListener("click", verifyHealth);

  ui.el.btnWsReconnect?.addEventListener("click", () => {
    if (!apiClient.getAccessToken()) {
      ui.appendLog("warn", "Intentando diagnóstico WSS sin JWT (el servidor debe rechazar con 4401 si exige sesión).");
    }
    connectWssNow();
  });

  ui.el.btnExhibicionCheck?.addEventListener("click", async () => {
    try {
      const list = await apiClient.getPublicExhibicion();
      ui.appendLog(
        "info",
        list.length > 0
          ? `Unidades en exhibición: ${list.map((u) => `#${u.id_vehiculo} ${u.nombre}`).join(", ")}`
          : "No hay unidades en estado EXHIBICION actualmente."
      );
    } catch (err) {
      ui.appendLog("error", `Error al consultar /api/public/exhibicion: ${err?.message || "Error"}`);
    }
  });

  // Simulador escritorio
  [ui.el.simAlpha, ui.el.simBeta, ui.el.simGamma].forEach((input) => {
    input?.addEventListener("input", updateSimulatorLabels);
  });
  ui.el.btnSimEnable?.addEventListener("click", startDesktopSimulator);
  ui.el.btnSimCenter?.addEventListener("click", () => {
    if (!calibration) {
      const s = readSimulatorSample();
      calibration = createNeutralCalibration(s, orientationConfig);
      autoCalibrated = false;
      ui.updateCalibrationSummary(calibration, false);
    }
    if (ui.el.simAlpha) ui.el.simAlpha.value = String(Math.round(calibration.alpha0));
    if (ui.el.simBeta) ui.el.simBeta.value = String(Math.round(calibration.beta0));
    if (ui.el.simGamma) ui.el.simGamma.value = String(Math.round(calibration.gamma0));
    updateSimulatorLabels();
  });
  ui.el.btnSimShakeUp?.addEventListener("click", () => triggerSimulatedShake("UP"));
  ui.el.btnSimShakeDown?.addEventListener("click", () => triggerSimulatedShake("DOWN"));
  ui.el.btnSimBrakeOnly?.addEventListener("click", triggerIsolatedBrakeTest);

  // Ajustes de umbrales e inversión de ejes
  function syncThresholdsFromInputs() {
    orientationConfig.tractionDeadzoneDeg = Number(ui.el.cfgTractionDeadzone?.value || 10);
    orientationConfig.cabinDeadzoneDeg = Number(ui.el.cfgCabinDeadzone?.value || 15);
    orientationConfig.hysteresisDeg = Number(ui.el.cfgHysteresis?.value ?? 3);
    orientationConfig.invertBeta = Boolean(ui.el.cfgInvertBeta?.checked);
    orientationConfig.invertGamma = Boolean(ui.el.cfgInvertGamma?.checked);
    orientationConfig.invertAlpha = Boolean(ui.el.cfgInvertAlpha?.checked);

    shakeConfig.thresholdMs2 = Number(ui.el.cfgShakeThreshold?.value || 2.5);
    shakeConfig.cooldownMs = Number(ui.el.cfgShakeCooldown?.value || 700);
    const rawPulse = ui.el.cfgShakePulse?.value;
    shakeConfig.pulseMs = rawPulse !== undefined && rawPulse !== "" ? Number(rawPulse) : 0;

    const stabilityMs = Number(ui.el.cfgStabilityMs?.value || 250);
    controllerConfig.stabilityMs = stabilityMs;
    controllerConfig.shakePulseMs = shakeConfig.pulseMs;
    controller.setConfig({
      stabilityMs,
      shakePulseMs: shakeConfig.pulseMs,
    });
    ui.syncThresholdLabels(orientationConfig, shakeConfig, controllerConfig);
    renderVisualizerFrame();
  }

  [
    ui.el.cfgTractionDeadzone,
    ui.el.cfgCabinDeadzone,
    ui.el.cfgHysteresis,
    ui.el.cfgStabilityMs,
    ui.el.cfgShakeThreshold,
    ui.el.cfgShakeCooldown,
    ui.el.cfgShakePulse,
    ui.el.cfgInvertBeta,
    ui.el.cfgInvertGamma,
    ui.el.cfgInvertAlpha,
  ].forEach((input) => {
    input?.addEventListener("input", syncThresholdsFromInputs);
    input?.addEventListener("change", syncThresholdsFromInputs);
  });

  ui.el.btnResetThresholds?.addEventListener("click", () => {
    orientationConfig = { ...APP_CONFIG.orientationDefaults };
    shakeConfig = { ...APP_CONFIG.shakeDefaults };
    controllerConfig = { ...APP_CONFIG.controllerDefaults };

    if (ui.el.cfgTractionDeadzone) ui.el.cfgTractionDeadzone.value = String(orientationConfig.tractionDeadzoneDeg);
    if (ui.el.cfgCabinDeadzone) ui.el.cfgCabinDeadzone.value = String(orientationConfig.cabinDeadzoneDeg);
    if (ui.el.cfgHysteresis) ui.el.cfgHysteresis.value = String(orientationConfig.hysteresisDeg);
    if (ui.el.cfgStabilityMs) ui.el.cfgStabilityMs.value = String(controllerConfig.stabilityMs);
    if (ui.el.cfgShakeThreshold) ui.el.cfgShakeThreshold.value = String(shakeConfig.thresholdMs2);
    if (ui.el.cfgShakeCooldown) ui.el.cfgShakeCooldown.value = String(shakeConfig.cooldownMs);
    if (ui.el.cfgShakePulse) ui.el.cfgShakePulse.value = String(shakeConfig.pulseMs);
    if (ui.el.cfgInvertBeta) ui.el.cfgInvertBeta.checked = false;
    if (ui.el.cfgInvertGamma) ui.el.cfgInvertGamma.checked = false;
    if (ui.el.cfgInvertAlpha) ui.el.cfgInvertAlpha.checked = false;

    controller.setConfig(controllerConfig);
    ui.syncThresholdLabels(orientationConfig, shakeConfig, controllerConfig);
    renderVisualizerFrame();
    ui.appendLog("info", "Umbrales y ejes restablecidos.");
  });

  ui.el.btnClearConsole?.addEventListener("click", () => ui.clearLog());

  ui.syncThresholdLabels(orientationConfig, shakeConfig, controllerConfig);
  updateSimulatorLabels();
  renderVisualizerFrame();
  verifyHealth();
  setInterval(verifyHealth, APP_CONFIG.healthPollMs);
  ui.appendLog("info", "Cabina sensorial lista en DESARMADO / LOCAL.");
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initApp);
  } else {
    initApp();
  }
}
