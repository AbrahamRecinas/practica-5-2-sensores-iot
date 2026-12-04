/**
 * Capa de presentación DOM y visualización gráfica en vivo.
 * Renderizado seguro: usa exclusivamente textContent, createElement y Canvas 2D (nunca innerHTML).
 */

import { APP_CONFIG } from "./config.js";

const MAPPING_TABLE_ROWS = Object.freeze([
  { signal: "Inclinación adelante (β)", condition: "Δβ <= -10° (estable 250 ms)", code: "1", action: "Avanzar" },
  { signal: "Inclinación atrás (β)", condition: "Δβ >= +10° (estable 250 ms)", code: "2", action: "Retroceder" },
  { signal: "Inclinación derecha (γ)", condition: "Δγ >= +10° (estable 250 ms)", code: "7", action: "Diagonal derecha (orugas der.)" },
  { signal: "Inclinación izquierda (γ)", condition: "Δγ <= -10° (estable 250 ms)", code: "8", action: "Diagonal izquierda (orugas izq.)" },
  { signal: "Rotación horaria (α)", condition: "Δα <= -15° circular (estable 250 ms)", code: "3", action: "Girar derecha (cabina)" },
  { signal: "Rotación antihoraria (α)", condition: "Δα >= +15° circular (estable 250 ms)", code: "4", action: "Girar izquierda (cabina)" },
  { signal: "Sacudida vertical arriba", condition: "Impulso >= +5 m/s² + frenado (100–300 ms)", code: "5", action: "Alzar pala (pulso 500 ms → 12)" },
  { signal: "Sacudida vertical abajo", condition: "Impulso <= -5 m/s² + frenado (100–300 ms)", code: "6", action: "Bajar pala (pulso 500 ms → 12)" },
  { signal: "Neutral / conflicto / fallo", condition: "Dentro de zona muerta o desarme", code: "12", action: "Detener (prioridad absoluta)" },
]);

function setBadge(el, text, variant) {
  if (!el) return;
  el.textContent = text;
  el.className = `badge status-pill bg-${variant}`;
}

function formatDeg(val) {
  return Number.isFinite(val) ? `${val.toFixed(1)}°` : "--°";
}

function formatAccel(val) {
  return Number.isFinite(val) ? val.toFixed(2) : "--";
}

function formatTimeNow() {
  const d = new Date();
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  const ms = String(d.getMilliseconds()).padStart(3, "0");
  return `${hh}:${mm}:${ss}.${ms}`;
}

export function createUi() {
  const el = {
    badgeSensors: document.getElementById("badge-sensors"),
    badgeWs: document.getElementById("badge-ws"),
    badgeApi: document.getElementById("badge-api"),
    badgeRds: document.getElementById("badge-rds"),
    badgeControllerState: document.getElementById("badge-controller-state"),
    badgeGravity: document.getElementById("badge-gravity"),
    badgeScreenAngle: document.getElementById("badge-screen-angle"),

    btnSensorsToggle: document.getElementById("btn-sensors-toggle"),
    btnCalibrate: document.getElementById("btn-calibrate"),
    btnModeLocal: document.getElementById("btn-mode-local"),
    btnModeRemote: document.getElementById("btn-mode-remote"),
    btnDeadman: document.getElementById("btn-deadman"),
    btnEmergencyStop: document.getElementById("btn-emergency-stop"),
    calibrationSummary: document.getElementById("calibration-summary"),
    armHint: document.getElementById("arm-hint"),

    canvas: document.getElementById("sensor-canvas"),
    gimbalWarning: document.getElementById("gimbal-warning"),

    valAlpha: document.getElementById("val-alpha"),
    valBeta: document.getElementById("val-beta"),
    valGamma: document.getElementById("val-gamma"),
    valAccelXy: document.getElementById("val-accel-xy"),
    valAccelZ: document.getElementById("val-accel-z"),
    valShakePhase: document.getElementById("val-shake-phase"),

    stageGesture: document.getElementById("stage-gesture"),
    stageRequested: document.getElementById("stage-requested"),
    stageHttp: document.getElementById("stage-http"),
    stageWss: document.getElementById("stage-wss"),

    tactileContainer: document.getElementById("tactile-controls-container"),
    catalogSourceBadge: document.getElementById("catalog-source-badge"),

    loginForm: document.getElementById("login-form"),
    inputEmail: document.getElementById("input-email"),
    inputPassword: document.getElementById("input-password"),
    inputVehicleId: document.getElementById("input-vehicle-id"),
    inputWsPath: document.getElementById("input-ws-path"),
    btnLogin: document.getElementById("btn-login"),
    btnLogout: document.getElementById("btn-logout"),
    btnHealthCheck: document.getElementById("btn-health-check"),
    btnWsReconnect: document.getElementById("btn-ws-reconnect"),
    btnExhibicionCheck: document.getElementById("btn-exhibicion-check"),
    sessionUserBadge: document.getElementById("session-user-badge"),
    sessionStatusDetail: document.getElementById("session-status-detail"),

    desktopSimulatorCard: document.getElementById("desktop-simulator-card"),
    simAlpha: document.getElementById("sim-alpha"),
    simBeta: document.getElementById("sim-beta"),
    simGamma: document.getElementById("sim-gamma"),
    simAlphaLabel: document.getElementById("sim-alpha-label"),
    simBetaLabel: document.getElementById("sim-beta-label"),
    simGammaLabel: document.getElementById("sim-gamma-label"),
    simScreenAngle: document.getElementById("sim-screen-angle"),
    btnSimEnable: document.getElementById("btn-sim-enable"),
    btnSimCenter: document.getElementById("btn-sim-center"),
    btnSimShakeUp: document.getElementById("btn-sim-shake-up"),
    btnSimShakeDown: document.getElementById("btn-sim-shake-down"),
    btnSimBrakeOnly: document.getElementById("btn-sim-brake-only"),

    cfgTractionDeadzone: document.getElementById("cfg-traction-deadzone"),
    cfgCabinDeadzone: document.getElementById("cfg-cabin-deadzone"),
    cfgHysteresis: document.getElementById("cfg-hysteresis"),
    cfgStabilityMs: document.getElementById("cfg-stability-ms"),
    cfgShakeThreshold: document.getElementById("cfg-shake-threshold"),
    cfgShakeCooldown: document.getElementById("cfg-shake-cooldown"),
    cfgShakePulse: document.getElementById("cfg-shake-pulse"),
    btnResetThresholds: document.getElementById("btn-reset-thresholds"),

    eventConsole: document.getElementById("event-console"),
    btnClearConsole: document.getElementById("btn-clear-console"),
    mappingTableBody: document.getElementById("mapping-table-body"),
  };

  function renderMappingTable() {
    if (!el.mappingTableBody) return;
    const rows = MAPPING_TABLE_ROWS.map((item) => {
      const tr = document.createElement("tr");
      const tdSignal = document.createElement("td");
      const tdCond = document.createElement("td");
      const tdCode = document.createElement("td");
      const tdAction = document.createElement("td");

      tdSignal.textContent = item.signal;
      tdCond.textContent = item.condition;
      tdCode.textContent = item.code;
      tdCode.className = "font-monospace fw-semibold";
      tdAction.textContent = item.action;

      tr.append(tdSignal, tdCond, tdCode, tdAction);
      return tr;
    });
    el.mappingTableBody.replaceChildren(...rows);
  }

  function appendLog(level, message) {
    if (!el.eventConsole) return;
    const li = document.createElement("li");
    const prefix = level === "error" ? "ERR" : level === "warn" ? "WRN" : level === "success" ? "OK " : "INF";
    const colorClass =
      level === "error"
        ? "text-danger"
        : level === "warn"
        ? "text-warning"
        : level === "success"
        ? "text-success"
        : "text-info-emphasis";

    li.className = colorClass;
    li.textContent = `[${formatTimeNow()}] [${prefix}] ${String(message)}`;

    el.eventConsole.prepend(li);
    while (el.eventConsole.children.length > APP_CONFIG.consoleMaxEntries) {
      el.eventConsole.removeChild(el.eventConsole.lastElementChild);
    }
  }

  function clearLog() {
    if (el.eventConsole) el.eventConsole.replaceChildren();
  }

  function updateSensorsBadge(status, detail = "") {
    const map = {
      inactive: ["Sensores: Inactivos", "secondary"],
      listening: ["Sensores: Esperando", "info"],
      active: ["Sensores: Activos", "success"],
      simulated: ["Sensores: Simulación local", "info"],
      stale: ["Sensores: Señal atrasada", "warning"],
      no_hardware: ["Sensores: Sin hardware", "warning"],
      denied: ["Sensores: Permiso denegado", "danger"],
      insecure: ["Sensores: Requiere HTTPS", "danger"],
      unsupported: ["Sensores: No soportados", "warning"],
    };
    const [label, variant] = map[status] || [`Sensores: ${detail || status}`, "secondary"];
    setBadge(el.badgeSensors, label, variant);
  }

  function updateWsBadge(status, detail = "") {
    const map = {
      disconnected: ["WSS: Desconectado", "secondary"],
      connecting: ["WSS: Conectando...", "info"],
      connected: ["WSS: Conectado", "success"],
      reconnecting: [`WSS: ${detail || "Reconectando"}`, "warning"],
      error: [`WSS: ${detail || "Error"}`, "danger"],
    };
    const [label, variant] = map[status] || ["WSS: Desconocido", "secondary"];
    setBadge(el.badgeWs, label, variant);
  }

  function updateHealthBadges({ apiOnline, rdsStatus, latencyMs = null }) {
    setBadge(
      el.badgeApi,
      apiOnline ? "API AWS: Online" : "API AWS: Sin conexión",
      apiOnline ? "success" : "danger"
    );

    if (rdsStatus === "online") {
      const lat = latencyMs !== null ? ` (${latencyMs} ms)` : "";
      setBadge(el.badgeRds, `RDS: Online${lat}`, "success");
    } else if (rdsStatus === "offline" || rdsStatus === "error") {
      setBadge(el.badgeRds, "RDS: Sin verificar", "warning");
    } else {
      setBadge(el.badgeRds, "RDS: Sin verificar", "secondary");
    }
  }

  function updateControllerState(ctrlState) {
    if (!ctrlState) return;
    const variantMap = {
      DESARMADO: "secondary",
      LOCAL: "info",
      ARMADO: "success",
      ENVIANDO: "primary",
      ERROR: "danger",
    };
    const variant = variantMap[ctrlState.state] || "secondary";
    setBadge(
      el.badgeControllerState,
      `Estado: ${ctrlState.state} (${ctrlState.controlMode})`,
      variant
    );

    if (el.btnModeLocal && el.btnModeRemote) {
      el.btnModeLocal.classList.toggle("active", ctrlState.controlMode === "LOCAL");
      el.btnModeRemote.classList.toggle("active", ctrlState.controlMode === "REMOTO");
    }

    if (el.btnDeadman) {
      el.btnDeadman.classList.toggle("is-held", Boolean(ctrlState.deadmanHeld));
      el.btnDeadman.setAttribute("aria-pressed", ctrlState.deadmanHeld ? "true" : "false");
    }

    if (el.armHint) {
      if (ctrlState.controlMode === "LOCAL") {
        el.armHint.textContent =
          "Modo LOCAL activo: procesa orientación y sacudidas sin transmitir a AWS.";
      } else if (ctrlState.state === "ARMADO" || ctrlState.state === "ENVIANDO") {
        el.armHint.textContent =
          "ARMADO: mantén presionado el botón de habilitación. Soltar o perder señal dispara 12 · DETENER.";
      } else if (ctrlState.missingArmRequirements?.length > 0) {
        el.armHint.textContent = `Para armar falta: ${ctrlState.missingArmRequirements.join(", ")}.`;
      } else {
        el.armHint.textContent = "Listo en neutral: mantén presionada la habilitación mantenida para armar.";
      }
    }
  }

  function updateCalibrationSummary(calibration) {
    if (!el.calibrationSummary) return;
    if (!calibration) {
      el.calibrationSummary.textContent = "Neutral: sin calibrar";
      return;
    }
    el.calibrationSummary.textContent =
      `Neutral α0:${calibration.alpha0.toFixed(1)}° β0:${calibration.beta0.toFixed(1)}° γ0:${calibration.gamma0.toFixed(1)}°`;
  }

  function updateTelemetryReadings({
    orientationResult,
    shakeResult,
    linearAccel,
    accelSource,
    gravityReliable,
    screenAngle,
  }) {
    const raw = orientationResult?.telemetry?.raw;
    const filtered = orientationResult?.telemetry?.filtered;

    if (el.valAlpha) {
      el.valAlpha.textContent = `${formatDeg(raw?.alpha)} / ${formatDeg(filtered?.alpha)}`;
    }
    if (el.valBeta) {
      el.valBeta.textContent = `${formatDeg(raw?.beta)} / ${formatDeg(filtered?.beta)}`;
    }
    if (el.valGamma) {
      el.valGamma.textContent = `${formatDeg(raw?.gamma)} / ${formatDeg(filtered?.gamma)}`;
    }

    if (el.valAccelXy) {
      el.valAccelXy.textContent = `${formatAccel(linearAccel?.x)} / ${formatAccel(linearAccel?.y)} m/s²`;
    }
    if (el.valAccelZ) {
      const azW = shakeResult?.telemetry?.azWorld;
      el.valAccelZ.textContent = `${formatAccel(linearAccel?.z)} / ${formatAccel(azW)} m/s²`;
    }
    if (el.valShakePhase) {
      const phase = shakeResult?.telemetry?.phase || "IDLE";
      const axis = orientationResult?.telemetry?.activeAxis || "neutral";
      el.valShakePhase.textContent = `${phase} / ${axis}`;
    }

    if (el.badgeGravity) {
      if (!accelSource || accelSource === "unavailable") {
        el.badgeGravity.textContent = "Gravedad: Sin señal";
        el.badgeGravity.className = "badge bg-secondary";
      } else if (gravityReliable) {
        const srcText = accelSource === "hardware_linear" ? "Lineal nativo" : accelSource === "simulated" ? "Simulado" : "Pasa-bajos OK";
        el.badgeGravity.textContent = `Gravedad: ${srcText}`;
        el.badgeGravity.className = "badge bg-success";
      } else {
        el.badgeGravity.textContent = "Gravedad: No fiable (sacudida deshabilitada)";
        el.badgeGravity.className = "badge bg-warning text-dark";
      }
    }

    if (el.badgeScreenAngle) {
      el.badgeScreenAngle.textContent = `Pantalla: ${Number(screenAngle || 0)}°`;
    }

    if (el.gimbalWarning) {
      el.gimbalWarning.classList.toggle("d-none", !orientationResult?.telemetry?.gimbalWarning);
    }
  }

  function updateStages({ gestureText, requestedText, httpText, wssText }) {
    if (gestureText !== undefined && el.stageGesture) el.stageGesture.textContent = gestureText;
    if (requestedText !== undefined && el.stageRequested) el.stageRequested.textContent = requestedText;
    if (httpText !== undefined && el.stageHttp) el.stageHttp.textContent = httpText;
    if (wssText !== undefined && el.stageWss) el.stageWss.textContent = wssText;
  }

  function renderTactileButtons(catalogList, userRole, onClickCode) {
    if (!el.tactileContainer) return;
    const auxCodes = new Set(APP_CONFIG.tactileAuxiliaryCodes);
    const entries = (Array.isArray(catalogList) ? catalogList : [])
      .filter((item) => {
        const cf = Number(item?.codigo_fisico ?? item?.codigo);
        const isBase = item?.duracion_ms === null || item?.duracion_ms === undefined || Number(item.duracion_ms) <= 0;
        return auxCodes.has(cf) && isBase;
      })
      .sort((a, b) => Number(a.codigo_fisico ?? a.codigo) - Number(b.codigo_fisico ?? b.codigo));

    const buttons = entries.map((item) => {
      const cf = Number(item.codigo_fisico ?? item.codigo);
      const active = item.activo !== false && item.activo !== 0;
      const capActive = item.capacidad_activa !== false && item.capacidad_activa !== 0;
      const baseActive = item.base_activa !== false && item.base_activa !== 0;
      const guestAllowed = item.permitido_invitado === true || item.permitido_invitado === 1;
      const blockedByRole = userRole === "INVITADO" && !guestAllowed;
      const enabled = active && capActive && baseActive && !blockedByRole;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = APP_CONFIG.criticalPhysicalCodes.includes(cf)
        ? "btn btn-outline-warning btn-sm"
        : "btn btn-outline-info btn-sm";
      btn.textContent = `${cf} · ${String(item.nombre || `Comando ${cf}`)}`;
      btn.disabled = !enabled;
      if (!enabled) {
        btn.title = blockedByRole ? "Restringido para invitado" : "Deshabilitado en catálogo";
      }
      btn.addEventListener("click", () => onClickCode(cf));
      return btn;
    });

    el.tactileContainer.replaceChildren(...buttons);
  }

  function updateSessionUi({ user, catalogSource }) {
    if (el.sessionUserBadge) {
      if (user) {
        el.sessionUserBadge.textContent = `${user.rol} · ${user.nombre || user.correo}`;
        el.sessionUserBadge.className = "badge bg-success";
      } else {
        el.sessionUserBadge.textContent = "Sin sesión";
        el.sessionUserBadge.className = "badge bg-secondary";
      }
    }
    if (el.btnLogout) el.btnLogout.disabled = !user;
    if (el.btnWsReconnect) el.btnWsReconnect.disabled = !user;
    if (el.catalogSourceBadge) {
      el.catalogSourceBadge.textContent = catalogSource || "Catálogo base";
      el.catalogSourceBadge.className =
        catalogSource === "Catálogo AWS" ? "badge bg-success" : "badge bg-secondary";
    }
  }

  /**
   * Dibuja en el Canvas:
   * 1) Plano de inclinación (gamma X / beta Y) con zona muerta 10° y postura neutral
   * 2) Brújula relativa alpha con zona muerta 15°
   * 3) Barra vertical de sacudida azWorld con umbrales ±5 m/s²
   */
  function drawVisualizer({
    orientationResult,
    shakeResult,
    calibration,
    thresholds,
    controllerState,
  }) {
    if (!el.canvas) return;
    const ctx = el.canvas.getContext("2d");
    if (!ctx) return;

    const w = el.canvas.width;
    const h = el.canvas.height;
    ctx.clearRect(0, 0, w, h);

    ctx.fillStyle = "#070b14";
    ctx.fillRect(0, 0, w, h);

    const filtered = orientationResult?.telemetry?.filtered || { alpha: 0, beta: 0, gamma: 0 };
    const cand = orientationResult?.candidate;
    const tractionDz = Number(thresholds?.tractionDeadzoneDeg ?? 10);
    const cabinDz = Number(thresholds?.cabinDeadzoneDeg ?? 15);
    const shakeThr = Number(thresholds?.shakeThresholdMs2 ?? 5);

    // 1. Retícula de inclinación (Beta / Gamma)
    const tiltCx = 160;
    const tiltCy = 152;
    const tiltRadius = 105;
    const maxDeg = 45;

    ctx.strokeStyle = "#1e293b";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(tiltCx, tiltCy, tiltRadius, 0, Math.PI * 2);
    ctx.stroke();

    // Ejes de referencia
    ctx.beginPath();
    ctx.moveTo(tiltCx - tiltRadius, tiltCy);
    ctx.lineTo(tiltCx + tiltRadius, tiltCy);
    ctx.moveTo(tiltCx, tiltCy - tiltRadius);
    ctx.lineTo(tiltCx, tiltCy + tiltRadius);
    ctx.stroke();

    // Zona muerta calibrada (±10°)
    const dzPx = (tractionDz / maxDeg) * tiltRadius;
    ctx.fillStyle = "rgba(56, 189, 248, 0.12)";
    ctx.strokeStyle = "#38bdf8";
    ctx.beginPath();
    ctx.arc(tiltCx, tiltCy, Math.min(dzPx, tiltRadius), 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Punto actual del teléfono (gamma horizontal, beta vertical)
    const clampedGamma = Math.max(-maxDeg, Math.min(maxDeg, filtered.gamma || 0));
    const clampedBeta = Math.max(-maxDeg, Math.min(maxDeg, filtered.beta || 0));
    const px = tiltCx + (clampedGamma / maxDeg) * tiltRadius;
    const py = tiltCy + (clampedBeta / maxDeg) * tiltRadius;

    ctx.fillStyle = cand?.conflict ? "#ef4444" : cand?.isNeutral ? "#34d399" : "#f59e0b";
    ctx.beginPath();
    ctx.arc(px, py, 10, 0, Math.PI * 2);
    ctx.fill();

    // Silueta simplificada del teléfono orientada por gamma
    ctx.save();
    ctx.translate(tiltCx, tiltCy);
    ctx.rotate(((clampedGamma || 0) * Math.PI) / 180);
    ctx.strokeStyle = calibration ? "#94a3b8" : "#475569";
    ctx.lineWidth = 2;
    ctx.strokeRect(-14, -22, 28, 44);
    ctx.restore();

    ctx.fillStyle = "#cbd5e1";
    ctx.font = "12px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("Inclinación β / γ (Neutral al centro)", tiltCx, 24);
    ctx.fillStyle = "#94a3b8";
    ctx.fillText(`Zona muerta: ±${tractionDz}°`, tiltCx, 284);

    // 2. Brújula relativa Alpha
    const compCx = 415;
    const compCy = 152;
    const compRadius = 92;

    ctx.strokeStyle = "#1e293b";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(compCx, compCy, compRadius, 0, Math.PI * 2);
    ctx.stroke();

    // Sector de zona muerta de cabina (±15° arriba)
    const dzRad = (cabinDz * Math.PI) / 180;
    ctx.fillStyle = "rgba(52, 211, 153, 0.14)";
    ctx.beginPath();
    ctx.moveTo(compCx, compCy);
    ctx.arc(compCx, compCy, compRadius, -Math.PI / 2 - dzRad, -Math.PI / 2 + dzRad);
    ctx.closePath();
    ctx.fill();

    // Aguja de alpha relativo (Δα positivo antihorario/izq)
    const alphaRad = -Math.PI / 2 - ((filtered.alpha || 0) * Math.PI) / 180;
    ctx.strokeStyle = Math.abs(filtered.alpha || 0) >= cabinDz ? "#f59e0b" : "#34d399";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(compCx, compCy);
    ctx.lineTo(
      compCx + Math.cos(alphaRad) * (compRadius - 12),
      compCy + Math.sin(alphaRad) * (compRadius - 12)
    );
    ctx.stroke();

    ctx.fillStyle = "#e2e8f0";
    ctx.beginPath();
    ctx.arc(compCx, compCy, 5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "#cbd5e1";
    ctx.font = "12px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("Brújula relativa Δα (Cabina 3/4)", compCx, 24);
    ctx.fillStyle = "#94a3b8";
    ctx.fillText(`Δα: ${(filtered.alpha || 0).toFixed(1)}° (±${cabinDz}°)`, compCx, 284);

    // 3. Indicador de aceleración vertical Z mundo (Sacudida)
    const barX = 585;
    const barTop = 48;
    const barHeight = 206;
    const barMid = barTop + barHeight / 2;
    const maxAccel = Math.max(10, shakeThr * 2);

    ctx.strokeStyle = "#334155";
    ctx.lineWidth = 2;
    ctx.strokeRect(barX - 18, barTop, 36, barHeight);

    // Líneas de umbral ±threshold
    const thrOffset = (shakeThr / maxAccel) * (barHeight / 2);
    ctx.strokeStyle = "#f59e0b";
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(barX - 24, barMid - thrOffset);
    ctx.lineTo(barX + 24, barMid - thrOffset);
    ctx.moveTo(barX - 24, barMid + thrOffset);
    ctx.lineTo(barX + 24, barMid + thrOffset);
    ctx.stroke();
    ctx.setLineDash([]);

    const azW = shakeResult?.telemetry?.azWorld || 0;
    const clampedAz = Math.max(-maxAccel, Math.min(maxAccel, azW));
    const fillH = (clampedAz / maxAccel) * (barHeight / 2);

    ctx.fillStyle = Math.abs(azW) >= shakeThr ? "#38bdf8" : "#64748b";
    if (fillH >= 0) {
      ctx.fillRect(barX - 12, barMid - fillH, 24, fillH);
    } else {
      ctx.fillRect(barX - 12, barMid, 24, -fillH);
    }

    ctx.fillStyle = "#cbd5e1";
    ctx.font = "12px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("Sacudida Z", barX, 24);
    ctx.fillStyle = "#94a3b8";
    ctx.fillText(`${azW.toFixed(1)} m/s²`, barX, 284);

    if (controllerState?.activeShakePulse) {
      ctx.fillStyle = "#38bdf8";
      ctx.fillText(`PULSO ${controllerState.activeShakePulse.physicalCode}`, barX, 40);
    }
  }

  return {
    el,
    renderMappingTable,
    appendLog,
    clearLog,
    updateSensorsBadge,
    updateWsBadge,
    updateHealthBadges,
    updateControllerState,
    updateCalibrationSummary,
    updateTelemetryReadings,
    updateStages,
    renderTactileButtons,
    updateSessionUi,
    drawVisualizer,
  };
}
