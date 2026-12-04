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
  { signal: "Sacudida vertical arriba", condition: "Botón ▲ o tirón arriba >= 2.5 m/s²", code: "5", action: "Alzar pala (hasta soltar → 12)" },
  { signal: "Sacudida vertical abajo", condition: "Botón ▼ o tirón abajo <= -2.5 m/s²", code: "6", action: "Bajar pala (hasta soltar → 12)" },
  { signal: "Neutral / conflicto / fallo", condition: "Zona muerta o desarme", code: "12", action: "Detener (prioridad)" },
]);

function setDotPill(el, text, stateClass) {
  if (!el) return;
  const textEl = el.querySelector(".pill-text");
  if (textEl) {
    textEl.textContent = text;
  } else {
    el.textContent = text;
  }
  el.className = `status-dot-pill ${stateClass}`;
}

function setBadge(el, text, variant) {
  if (!el) return;
  el.textContent = text;
  el.className = `badge state-chip ms-auto bg-${variant}`;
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

    cockpitDrawer: document.getElementById("cockpit-drawer"),
    mechanismsSheet: document.getElementById("mechanisms-sheet"),
    tabBtnMechanisms: document.getElementById("tab-btn-mechanisms"),
    tabBtnConnection: document.getElementById("tab-btn-connection"),
    tabBtnSettings: document.getElementById("tab-btn-settings"),
    tabBtnSimulator: document.getElementById("tab-btn-simulator"),

    btnSensorsToggle: document.getElementById("btn-sensors-toggle"),
    btnCalibrate: document.getElementById("btn-calibrate"),
    btnOpenMechanisms: document.getElementById("btn-open-mechanisms"),
    btnPalaUp: document.getElementById("btn-pala-up"),
    btnPalaDown: document.getElementById("btn-pala-down"),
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

    miniReadoutTilt: document.getElementById("mini-readout-tilt"),
    miniReadoutAlpha: document.getElementById("mini-readout-alpha"),
    miniReadoutZ: document.getElementById("mini-readout-z"),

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
    tactileDesktopContainer: document.getElementById("tactile-controls-desktop"),
    catalogSourceBadge: document.getElementById("catalog-source-badge"),
    catalogSourceBadgeDesktop: document.getElementById("catalog-source-badge-desktop"),

    loginForm: document.getElementById("login-form"),
    inputEmail: document.getElementById("input-email"),
    inputPassword: document.getElementById("input-password"),
    selectVehicle: document.getElementById("select-vehicle"),
    headerVehicleBadge: document.getElementById("header-vehicle-badge"),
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
    lblTractionDz: document.getElementById("lbl-traction-dz"),
    lblCabinDz: document.getElementById("lbl-cabin-dz"),
    lblHysteresis: document.getElementById("lbl-hysteresis"),
    lblStabilityMs: document.getElementById("lbl-stability-ms"),
    lblShakeThreshold: document.getElementById("lbl-shake-threshold"),
    lblShakePulse: document.getElementById("lbl-shake-pulse"),
    lblShakeCooldown: document.getElementById("lbl-shake-cooldown"),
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
  }

  function openOffcanvas(offcanvasEl) {
    if (!offcanvasEl || typeof window === "undefined") return;
    if (window.bootstrap?.Offcanvas) {
      window.bootstrap.Offcanvas.getOrCreateInstance(offcanvasEl).show();
    }
  }

  function openMechanisms(isMobileViewport) {
    if (isMobileViewport) {
      openOffcanvas(el.mechanismsSheet);
    } else {
      openTab(el.tabBtnMechanisms);
    }
  }

  function syncThresholdLabels(oriCfg, shakeCfg, ctrlCfg) {
    if (el.lblTractionDz) el.lblTractionDz.textContent = `${oriCfg.tractionDeadzoneDeg}°`;
    if (el.lblCabinDz) el.lblCabinDz.textContent = `${oriCfg.cabinDeadzoneDeg}°`;
    if (el.lblHysteresis) el.lblHysteresis.textContent = `${oriCfg.hysteresisDeg}°`;
    if (el.lblStabilityMs) el.lblStabilityMs.textContent = `${ctrlCfg.stabilityMs} ms`;
    if (el.lblShakeThreshold) el.lblShakeThreshold.textContent = `${Number(shakeCfg.thresholdMs2).toFixed(1)} m/s²`;
    if (el.lblShakePulse) {
      el.lblShakePulse.textContent = Number(shakeCfg.pulseMs) > 0 ? `${shakeCfg.pulseMs} ms` : "Hasta soltar";
    }
    if (el.lblShakeCooldown) el.lblShakeCooldown.textContent = `${shakeCfg.cooldownMs} ms`;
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
      inactive: ["Sensores", "is-off"],
      listening: ["Sensores...", "is-info"],
      active: ["Sensores OK", "is-ok"],
      simulated: ["Simulado", "is-info"],
      stale: ["Pausados", "is-warn"],
      no_hardware: ["Sin HW", "is-warn"],
      denied: ["Sin permiso", "is-err"],
      insecure: ["Sin HTTPS", "is-err"],
      unsupported: ["No soportado", "is-warn"],
    };
    const [label, cls] = map[status] || [detail || status, "is-off"];
    setDotPill(el.badgeSensors, label, cls);
  }

  function updateWsBadge(status, detail = "", diagnostics = null) {
    const map = {
      disconnected: ["WSS", "is-off"],
      connecting: ["WSS...", "is-info"],
      connected: ["WSS OK", "is-ok"],
      reconnecting: ["WSS Reint.", "is-warn"],
      error: ["WSS Error", "is-err"],
    };
    const [label, cls] = map[status] || ["WSS", "is-off"];
    setDotPill(el.badgeWs, label, cls);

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
    setDotPill(el.badgeApi, apiOnline ? "API OK" : "API Off", apiOnline ? "is-ok" : "is-err");

    if (rdsStatus === "online") {
      const lat = latencyMs !== null ? ` ${latencyMs}ms` : "";
      setDotPill(el.badgeRds, `RDS OK${lat}`, "is-ok");
    } else {
      setDotPill(el.badgeRds, "RDS: Sin verificar", "is-off");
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
    setBadge(el.badgeControllerState, `${ctrlState.state}`, variant);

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
        el.deadmanSublabel.textContent = "Sin red · suelta para 12 · DETENER";
      } else {
        el.deadmanLabel.textContent = "MANTENER PARA MOVER";
        el.deadmanSublabel.textContent =
          ctrlState.controlMode === "LOCAL"
            ? "Modo LOCAL · postura neutral"
            : "Modo REAL · sesión + WSS + neutral";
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
    const prefix = isAuto ? "Auto · pulsa Calibrar" : "Calibrado";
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
    const azW = shakeResult?.telemetry?.azWorld;

    if (el.miniReadoutTilt) {
      el.miniReadoutTilt.textContent = `β:${formatDeg(filtered?.beta)} γ:${formatDeg(filtered?.gamma)}`;
    }
    if (el.miniReadoutAlpha) {
      el.miniReadoutAlpha.textContent = `Δα:${formatDeg(filtered?.alpha)}`;
    }
    if (el.miniReadoutZ) {
      el.miniReadoutZ.textContent = `Z:${formatAccel(azW)} m/s²`;
    }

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
      el.valAccelZ.textContent = `${formatAccel(linearAccel?.z)} / ${formatAccel(azW)} m/s²`;
    }
    if (el.valShakePhase) {
      const phase = shakeResult?.telemetry?.phase || "IDLE";
      const axis = orientationResult?.telemetry?.activeAxis || "neutral";
      el.valShakePhase.textContent = `${phase} / ${axis}`;
    }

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
        ? "badge pill-mini bg-success"
        : accelSource === "unavailable"
        ? "badge pill-mini bg-secondary"
        : "badge pill-mini bg-warning text-dark";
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

  function buildTactileButtonElements(entries, userRole, onClickCode) {
    return entries.map((item) => {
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
  }

  function renderTactileButtons(catalogList, userRole, onClickCode) {
    const auxCodes = new Set(APP_CONFIG.tactileAuxiliaryCodes);
    const entries = (Array.isArray(catalogList) ? catalogList : [])
      .filter((item) => {
        const cf = Number(item?.codigo_fisico ?? item?.codigo);
        const isBase = item?.duracion_ms === null || item?.duracion_ms === undefined || Number(item.duracion_ms) <= 0;
        return auxCodes.has(cf) && isBase;
      })
      .sort((a, b) => Number(a.codigo_fisico ?? a.codigo) - Number(b.codigo_fisico ?? b.codigo));

    if (el.tactileContainer) {
      el.tactileContainer.replaceChildren(...buildTactileButtonElements(entries, userRole, onClickCode));
    }
    if (el.tactileDesktopContainer) {
      el.tactileDesktopContainer.replaceChildren(...buildTactileButtonElements(entries, userRole, onClickCode));
    }
  }

  function renderVehicleOptions(vehicles = [], selectedId = 1) {
    if (!el.selectVehicle) return;
    if (!Array.isArray(vehicles) || vehicles.length === 0) {
      const opt = document.createElement("option");
      opt.value = String(selectedId || 1);
      opt.textContent = `#${selectedId || 1} · Grúa RC IoT (Base local)`;
      el.selectVehicle.replaceChildren(opt);
      if (el.headerVehicleBadge) {
        el.headerVehicleBadge.textContent = `MOD-GRUA-12F · #${selectedId || 1}`;
      }
      return;
    }

    const opts = vehicles.map((v) => {
      const vid = Number(v.id_vehiculo);
      const opt = document.createElement("option");
      opt.value = String(vid);
      const name = String(v.nombre || `Unidad ${vid}`);
      const status = v.estado_comercial ? ` · ${v.estado_comercial}` : "";
      const dev = v.dispositivo_conectado ? " · HW ON" : "";
      opt.textContent = `#${vid} · ${name}${status}${dev}`;
      if (vid === Number(selectedId)) {
        opt.selected = true;
      }
      return opt;
    });
    el.selectVehicle.replaceChildren(...opts);
    el.selectVehicle.value = String(selectedId);

    const active = vehicles.find((v) => Number(v.id_vehiculo) === Number(selectedId)) || vehicles[0];
    if (el.headerVehicleBadge && active) {
      el.headerVehicleBadge.textContent = `${active.modelo || "MOD-GRUA-12F"} · #${active.id_vehiculo}`;
    }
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

    const badgeText = catalogSource || "Catálogo base";
    const badgeCls = catalogSource === "Catálogo AWS" ? "badge bg-success" : "badge bg-secondary";
    if (el.catalogSourceBadge) {
      el.catalogSourceBadge.textContent = badgeText;
      el.catalogSourceBadge.className = badgeCls;
    }
    if (el.catalogSourceBadgeDesktop) {
      el.catalogSourceBadgeDesktop.textContent = badgeText;
      el.catalogSourceBadgeDesktop.className = badgeCls;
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
    const tiltCy = 128;
    const tiltRadius = 88;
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
    ctx.strokeRect(-11, -18, 22, 36);
    ctx.restore();

    ctx.fillStyle = "#cbd5e1";
    ctx.font = "12px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("Inclinación β / γ", tiltCx, 20);
    ctx.fillStyle = "#94a3b8";
    ctx.fillText(`ZM ±${tractionDz}°`, tiltCx, 238);

    // 2. Brújula relativa Alpha
    const compCx = 410;
    const compCy = 128;
    const compRadius = 80;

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
    ctx.fillText("Brújula Δα", compCx, 20);
    ctx.fillStyle = "#94a3b8";
    ctx.fillText(`ZM ±${cabinDz}°`, compCx, 238);

    // 3. Barra lateral vertical Z
    const barX = 585;
    const barTop = 38;
    const barHeight = 176;
    const barMid = barTop + barHeight / 2;
    const maxAccel = Math.max(10, shakeThr * 2);

    ctx.strokeStyle = "#334155";
    ctx.lineWidth = 2;
    ctx.strokeRect(barX - 17, barTop, 34, barHeight);

    const thrOffset = (shakeThr / maxAccel) * (barHeight / 2);
    ctx.strokeStyle = "#f59e0b";
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(barX - 23, barMid - thrOffset);
    ctx.lineTo(barX + 23, barMid - thrOffset);
    ctx.moveTo(barX - 23, barMid + thrOffset);
    ctx.lineTo(barX + 23, barMid + thrOffset);
    ctx.stroke();
    ctx.setLineDash([]);

    const azW = shakeResult?.telemetry?.azWorld || 0;
    const clampedAz = Math.max(-maxAccel, Math.min(maxAccel, azW));
    const fillH = (clampedAz / maxAccel) * (barHeight / 2);

    ctx.fillStyle = Math.abs(azW) >= shakeThr ? "#06b6d4" : "#64748b";
    if (fillH >= 0) {
      ctx.fillRect(barX - 11, barMid - fillH, 22, fillH);
    } else {
      ctx.fillRect(barX - 11, barMid, 22, -fillH);
    }

    ctx.fillStyle = "#cbd5e1";
    ctx.fillText("Sacudida Z", barX, 20);
    ctx.fillStyle = "#94a3b8";
    ctx.fillText(`${azW.toFixed(1)} m/s²`, barX, 238);

    if (controllerState?.activeShakePulse) {
      ctx.fillStyle = "#06b6d4";
      ctx.fillText(`PULSO ${controllerState.activeShakePulse.physicalCode}`, barX, 32);
    }
  }

  return {
    el,
    openTab,
    openOffcanvas,
    openMechanisms,
    syncThresholdLabels,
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
    renderVehicleOptions,
    updateSessionUi,
    drawVisualizer,
  };
}
