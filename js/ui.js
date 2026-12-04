/**
 * Capa de presentación DOM y visualización gráfica en vivo.
 * Renderizado seguro: usa exclusivamente textContent, createElement, style.transform y Canvas 2D (cero innerHTML).
 */

import { APP_CONFIG } from "./config.js";

const MAPPING_TABLE_ROWS = Object.freeze([
  { signal: "Inclinación adelante (β)", condition: "Δβ <= -10° (250 ms)", code: "1", action: "Avanzar" },
  { signal: "Inclinación atrás (β)", condition: "Δβ >= +10° (250 ms)", code: "2", action: "Retroceder" },
  { signal: "Inclinación derecha (γ)", condition: "Δγ >= +10° (250 ms)", code: "7", action: "Diagonal derecha" },
  { signal: "Inclinación izquierda (γ)", condition: "Δγ <= -10° (250 ms)", code: "8", action: "Diagonal izquierda" },
  { signal: "Rotación horaria (α)", condition: "Δα <= -15° circular", code: "3", action: "Girar derecha" },
  { signal: "Rotación antihoraria (α)", condition: "Δα >= +15° circular", code: "4", action: "Girar izquierda" },
  { signal: "Sacudida vertical arriba", condition: ">= +5 m/s² + freno", code: "5", action: "Alzar pala (500 ms → 12)" },
  { signal: "Sacudida vertical abajo", condition: "<= -5 m/s² + freno", code: "6", action: "Bajar pala (500 ms → 12)" },
  { signal: "Neutral / conflicto / fallo", condition: "Zona muerta o desarme", code: "12", action: "Detener (prioridad)" },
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

    btnQuickConnection: document.getElementById("btn-quick-connection"),
    tabBtnConnection: document.getElementById("tab-btn-connection"),
    tabBtnSettings: document.getElementById("tab-btn-settings"),

    btnSensorsToggle: document.getElementById("btn-sensors-toggle"),
    btnCalibrate: document.getElementById("btn-calibrate"),
    btnModeLocal: document.getElementById("btn-mode-local"),
    btnModeRemote: document.getElementById("btn-mode-remote"),
    btnDeadman: document.getElementById("btn-deadman"),
    deadmanLabel: document.getElementById("deadman-label"),
    deadmanSublabel: document.getElementById("deadman-sublabel"),
    btnEmergencyStop: document.getElementById("btn-emergency-stop"),
    calibrationSummary: document.getElementById("calibration-summary"),
    armDiagnosticBanner: document.getElementById("arm-diagnostic-banner"),

    phone3dModel: document.getElementById("phone-3d-model"),
    canvas: document.getElementById("sensor-canvas"),
    gimbalWarning: document.getElementById("gimbal-warning"),

    valAlpha: document.getElementById("val-alpha"),
    valBeta: document.getElementById("val-beta"),
    valGamma: document.getElementById("val-gamma"),
    valAccelXy: document.getElementById("val-accel-xy"),
    valAccelZ: document.getElementById("val-accel-z"),
    valShakePhase: document.getElementById("val-shake-phase"),
    accelSourceLabel: document.getElementById("accel-source-label"),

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

    wsDiagState: document.getElementById("ws-diag-state"),
    wsDiagUrl: document.getElementById("ws-diag-url"),
    wsDiagClose: document.getElementById("ws-diag-close"),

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
    cfgInvertBeta: document.getElementById("cfg-invert-beta"),
    cfgInvertGamma: document.getElementById("cfg-invert-gamma"),
    cfgInvertAlpha: document.getElementById("cfg-invert-alpha"),
    btnResetThresholds: document.getElementById("btn-reset-thresholds"),

    eventConsole: document.getElementById("event-console"),
    btnClearConsole: document.getElementById("btn-clear-console"),
    mappingTableBody: document.getElementById("mapping-table-body"),
  };

  function openTab(tabButtonEl) {
    if (!tabButtonEl) return;
    if (typeof window !== "undefined" && window.bootstrap?.Tab) {
      window.bootstrap.Tab.getOrCreateInstance(tabButtonEl).show();
    } else {
      tabButtonEl.click();
    }
    tabButtonEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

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
      simulated: ["Sensores: Simulado", "info"],
      stale: ["Sensores: Pausados", "warning"],
      no_hardware: ["Sensores: Sin HW", "warning"],
      denied: ["Sensores: Sin permiso", "danger"],
      insecure: ["Sensores: Requiere HTTPS", "danger"],
      unsupported: ["Sensores: No soportados", "warning"],
    };
    const [label, variant] = map[status] || [`Sensores: ${detail || status}`, "secondary"];
    setBadge(el.badgeSensors, label, variant);
  }

  function updateWsBadge(status, detail = "", diagnostics = null) {
    const map = {
      disconnected: ["WSS: Desconectado", "secondary"],
      connecting: ["WSS: Conectando...", "info"],
      connected: ["WSS: Conectado", "success"],
      reconnecting: [`WSS: ${detail || "Reconectando"}`, "warning"],
      error: [`WSS: ${detail || "Error"}`, "danger"],
    };
    const [label, variant] = map[status] || ["WSS: Desconocido", "secondary"];
    setBadge(el.badgeWs, label, variant);

    if (diagnostics) {
      if (el.wsDiagState) {
        el.wsDiagState.textContent = diagnostics.readyStateName || "CLOSED";
        el.wsDiagState.className =
          diagnostics.readyStateName === "OPEN"
            ? "text-success"
            : diagnostics.readyStateName === "CONNECTING"
            ? "text-info"
            : "text-warning";
      }
      if (el.wsDiagUrl) {
        el.wsDiagUrl.textContent = diagnostics.maskedUrl || "--";
      }
      if (el.wsDiagClose) {
        if (diagnostics.lastCloseCode !== null && diagnostics.lastCloseCode !== undefined) {
          const reason = diagnostics.lastCloseReason ? ` (${diagnostics.lastCloseReason})` : "";
          el.wsDiagClose.textContent = `Cód. ${diagnostics.lastCloseCode}${reason}`;
        } else if (status === "connected") {
          el.wsDiagClose.textContent = "Canal activo";
          el.wsDiagClose.className = "text-success text-end";
        } else {
          el.wsDiagClose.textContent = detail || "Sin errores";
        }
      }
    }
  }

  function updateHealthBadges({ apiOnline, rdsStatus, latencyMs = null }) {
    setBadge(
      el.badgeApi,
      apiOnline ? "API: Online" : "API: Offline",
      apiOnline ? "success" : "danger"
    );

    if (rdsStatus === "online") {
      const lat = latencyMs !== null ? ` (${latencyMs} ms)` : "";
      setBadge(el.badgeRds, `RDS: Online${lat}`, "success");
    } else {
      setBadge(el.badgeRds, "RDS: Sin verificar", "secondary");
    }
  }

  function updateControllerState(ctrlState) {
    if (!ctrlState) return;
    const variantMap = {
      DESARMADO: "secondary",
      LOCAL: "warning",
      ARMADO: "success",
      ENVIANDO: "info",
      ERROR: "danger",
    };
    const variant = variantMap[ctrlState.state] || "secondary";
    setBadge(
      el.badgeControllerState,
      `${ctrlState.state} · ${ctrlState.controlMode}`,
      variant
    );

    if (el.btnModeLocal && el.btnModeRemote) {
      el.btnModeLocal.classList.toggle("active", ctrlState.controlMode === "LOCAL");
      el.btnModeRemote.classList.toggle("active", ctrlState.controlMode === "REMOTO");
    }

    if (el.btnDeadman) {
      const heldLocal = ctrlState.deadmanHeld && ctrlState.controlMode === "LOCAL";
      const heldRemote = ctrlState.deadmanHeld && ctrlState.controlMode === "REMOTO";
      el.btnDeadman.classList.toggle("is-held-local", heldLocal);
      el.btnDeadman.classList.toggle("is-held-remote", heldRemote);
      el.btnDeadman.setAttribute("aria-pressed", ctrlState.deadmanHeld ? "true" : "false");
    }

    if (el.deadmanLabel && el.deadmanSublabel) {
      if (ctrlState.deadmanHeld && ctrlState.controlMode === "REMOTO") {
        el.deadmanLabel.textContent = "ARMADO · MUEVE EL TELÉFONO";
        el.deadmanSublabel.textContent = "Suelta para enviar 12 · DETENER";
      } else if (ctrlState.deadmanHeld && ctrlState.controlMode === "LOCAL") {
        el.deadmanLabel.textContent = "LOCAL ACTIVO · MUEVE EL TELÉFONO";
        el.deadmanSublabel.textContent = "Simulación sin red · suelta para 12 · DETENER";
      } else {
        el.deadmanLabel.textContent = "MANTÉN PRESIONADO PARA OPERAR";
        el.deadmanSublabel.textContent =
          ctrlState.controlMode === "LOCAL"
            ? "Modo LOCAL (sin WSS) · requiere postura neutral"
            : "Modo REAL · requiere sesión, WSS y neutral";
      }
    }

    if (el.armDiagnosticBanner) {
      const diag = ctrlState.armDiagnostic || "Activa los sensores primero";
      el.armDiagnosticBanner.textContent = diag;
      el.armDiagnosticBanner.classList.remove("is-ready", "is-armed");
      if (ctrlState.deadmanHeld) {
        el.armDiagnosticBanner.classList.add("is-armed");
      } else if (ctrlState.canArm) {
        el.armDiagnosticBanner.classList.add("is-ready");
      }
    }
  }

  function updateCalibrationSummary(calibration, isAuto = false) {
    if (!el.calibrationSummary) return;
    if (!calibration) {
      el.calibrationSummary.textContent = "Neutral: sin calibrar";
      return;
    }
    const prefix = isAuto ? "Calibración automática · pulsa Calibrar" : "Calibrado";
    el.calibrationSummary.textContent =
      `${prefix} (β0:${calibration.beta0.toFixed(0)}° γ0:${calibration.gamma0.toFixed(0)}°)`;
  }

  function updateTelemetryReadings({
    orientationResult,
    shakeResult,
    linearAccel,
    accelSource,
    accelSourceLabel,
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

    // Animar el teléfono 3D en cabecera de tarjeta
    if (el.phone3dModel && filtered) {
      const rx = Math.max(-45, Math.min(45, -(filtered.beta || 0)));
      const ry = Math.max(-45, Math.min(45, filtered.gamma || 0));
      const rz = Math.max(-45, Math.min(45, -(filtered.alpha || 0) * 0.5));
      el.phone3dModel.style.transform = `rotateX(${rx.toFixed(1)}deg) rotateY(${ry.toFixed(1)}deg) rotateZ(${rz.toFixed(1)}deg)`;
    }

    const srcText =
      accelSourceLabel ||
      (accelSource === "hardware_linear"
        ? "Lineal nativa"
        : accelSource === "simulated"
        ? "Simulada"
        : gravityReliable
        ? "Estimada sin gravedad"
        : "No fiable");

    if (el.badgeGravity) {
      el.badgeGravity.textContent = srcText;
      el.badgeGravity.className = gravityReliable
        ? "badge status-pill bg-success"
        : accelSource === "unavailable"
        ? "badge status-pill bg-secondary"
        : "badge status-pill bg-warning text-dark";
    }
    if (el.accelSourceLabel) {
      el.accelSourceLabel.textContent = `Fuente: ${srcText}`;
      el.accelSourceLabel.className = gravityReliable ? "badge bg-success" : "badge bg-warning text-dark";
    }

    if (el.badgeScreenAngle) {
      el.badgeScreenAngle.textContent = `${Number(screenAngle || 0)}°`;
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
        ? "btn btn-outline-warning btn-sm fw-semibold"
        : "btn btn-outline-info btn-sm fw-semibold";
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
    if (el.catalogSourceBadge) {
      el.catalogSourceBadge.textContent = catalogSource || "Catálogo base";
      el.catalogSourceBadge.className =
        catalogSource === "Catálogo AWS" ? "badge bg-success" : "badge bg-secondary";
    }
  }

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

    ctx.fillStyle = "#060a14";
    ctx.fillRect(0, 0, w, h);

    const filtered = orientationResult?.telemetry?.filtered || { alpha: 0, beta: 0, gamma: 0 };
    const cand = orientationResult?.candidate;
    const tractionDz = Number(thresholds?.tractionDeadzoneDeg ?? 10);
    const cabinDz = Number(thresholds?.cabinDeadzoneDeg ?? 15);
    const shakeThr = Number(thresholds?.shakeThresholdMs2 ?? 5);

    // 1. Diana de inclinación (Beta / Gamma)
    const tiltCx = 160;
    const tiltCy = 132;
    const tiltRadius = 92;
    const maxDeg = 45;

    ctx.strokeStyle = "#1e293b";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(tiltCx, tiltCy, tiltRadius, 0, Math.PI * 2);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(tiltCx - tiltRadius, tiltCy);
    ctx.lineTo(tiltCx + tiltRadius, tiltCy);
    ctx.moveTo(tiltCx, tiltCy - tiltRadius);
    ctx.lineTo(tiltCx, tiltCy + tiltRadius);
    ctx.stroke();

    const dzPx = (tractionDz / maxDeg) * tiltRadius;
    ctx.fillStyle = "rgba(6, 182, 212, 0.14)";
    ctx.strokeStyle = "#06b6d4";
    ctx.beginPath();
    ctx.arc(tiltCx, tiltCy, Math.min(dzPx, tiltRadius), 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    const clampedGamma = Math.max(-maxDeg, Math.min(maxDeg, filtered.gamma || 0));
    const clampedBeta = Math.max(-maxDeg, Math.min(maxDeg, filtered.beta || 0));
    const px = tiltCx + (clampedGamma / maxDeg) * tiltRadius;
    const py = tiltCy + (clampedBeta / maxDeg) * tiltRadius;

    ctx.fillStyle = cand?.conflict ? "#ef4444" : cand?.isNeutral ? "#10b981" : "#f59e0b";
    ctx.beginPath();
    ctx.arc(px, py, 9, 0, Math.PI * 2);
    ctx.fill();

    ctx.save();
    ctx.translate(tiltCx, tiltCy);
    ctx.rotate(((clampedGamma || 0) * Math.PI) / 180);
    ctx.strokeStyle = calibration ? "#94a3b8" : "#475569";
    ctx.lineWidth = 2;
    ctx.strokeRect(-12, -19, 24, 38);
    ctx.restore();

    ctx.fillStyle = "#cbd5e1";
    ctx.font = "12px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("Inclinación β / γ", tiltCx, 22);
    ctx.fillStyle = "#94a3b8";
    ctx.fillText(`Zona muerta: ±${tractionDz}°`, tiltCx, 246);

    // 2. Brújula relativa Alpha
    const compCx = 410;
    const compCy = 132;
    const compRadius = 82;

    ctx.strokeStyle = "#1e293b";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(compCx, compCy, compRadius, 0, Math.PI * 2);
    ctx.stroke();

    const dzRad = (cabinDz * Math.PI) / 180;
    ctx.fillStyle = "rgba(16, 185, 129, 0.14)";
    ctx.beginPath();
    ctx.moveTo(compCx, compCy);
    ctx.arc(compCx, compCy, compRadius, -Math.PI / 2 - dzRad, -Math.PI / 2 + dzRad);
    ctx.closePath();
    ctx.fill();

    const alphaRad = -Math.PI / 2 - ((filtered.alpha || 0) * Math.PI) / 180;
    ctx.strokeStyle = Math.abs(filtered.alpha || 0) >= cabinDz ? "#f59e0b" : "#10b981";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(compCx, compCy);
    ctx.lineTo(
      compCx + Math.cos(alphaRad) * (compRadius - 10),
      compCy + Math.sin(alphaRad) * (compRadius - 10)
    );
    ctx.stroke();

    ctx.fillStyle = "#e2e8f0";
    ctx.beginPath();
    ctx.arc(compCx, compCy, 4.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "#cbd5e1";
    ctx.fillText("Brújula relativa Δα", compCx, 22);
    ctx.fillStyle = "#94a3b8";
    ctx.fillText(`Δα: ${(filtered.alpha || 0).toFixed(1)}° (±${cabinDz}°)`, compCx, 246);

    // 3. Barra de aceleración Z mundo
    const barX = 585;
    const barTop = 42;
    const barHeight = 180;
    const barMid = barTop + barHeight / 2;
    const maxAccel = Math.max(10, shakeThr * 2);

    ctx.strokeStyle = "#334155";
    ctx.lineWidth = 2;
    ctx.strokeRect(barX - 18, barTop, 36, barHeight);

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

    ctx.fillStyle = Math.abs(azW) >= shakeThr ? "#06b6d4" : "#64748b";
    if (fillH >= 0) {
      ctx.fillRect(barX - 12, barMid - fillH, 24, fillH);
    } else {
      ctx.fillRect(barX - 12, barMid, 24, -fillH);
    }

    ctx.fillStyle = "#cbd5e1";
    ctx.fillText("Sacudida Z", barX, 22);
    ctx.fillStyle = "#94a3b8";
    ctx.fillText(`${azW.toFixed(1)} m/s²`, barX, 246);

    if (controllerState?.activeShakePulse) {
      ctx.fillStyle = "#06b6d4";
      ctx.fillText(`PULSO ${controllerState.activeShakePulse.physicalCode}`, barX, 36);
    }
  }

  return {
    el,
    openTab,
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
