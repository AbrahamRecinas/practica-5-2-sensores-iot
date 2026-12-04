import test from "node:test";
import assert from "node:assert/strict";
import {
  CONTROL_MODES,
  CONTROLLER_STATES,
  createCommandController,
} from "../js/command-controller.js";
import { describeWsCloseCode, maskWsTokenUrl, resolveWsUrl } from "../js/ws-client.js";
import { extractTokenFromAuthResponse } from "../js/api-client.js";

const MOCK_CATALOG = [
  { id_comando: 101, codigo_fisico: 1, nombre: "Avanzar", activo: 1, permitido_invitado: 1 },
  { id_comando: 102, codigo_fisico: 2, nombre: "Retroceder", activo: 1, permitido_invitado: 1 },
  { id_comando: 105, codigo_fisico: 5, nombre: "Alzar pala", activo: 1, permitido_invitado: 1 },
  { id_comando: 106, codigo_fisico: 6, nombre: "Bajar pala", activo: 1, permitido_invitado: 1 },
  { id_comando: 109, codigo_fisico: 9, nombre: "Luces", activo: 1, permitido_invitado: 1 },
  { id_comando: 111, codigo_fisico: 11, nombre: "Demo fábrica", activo: 1, permitido_invitado: 0 },
  { id_comando: 112, codigo_fisico: 12, nombre: "Detener", activo: 1, permitido_invitado: 1 },
];

function makeOrientation(physicalCode, { isNeutral = false, isValid = true, conflict = false, reason = "ACTIVE" } = {}) {
  return {
    candidate: {
      physicalCode,
      label: physicalCode === 12 ? "Detener" : `Cmd ${physicalCode}`,
      isNeutral,
      isValid,
      conflict,
      reason,
    },
    telemetry: {
      filtered: {
        alpha: 0,
        beta: isNeutral ? 1.5 : 18,
        gamma: 0,
      },
    },
  };
}

test("inicia siempre en DESARMADO y modo LOCAL con diagnóstico claro", () => {
  const ctrl = createCommandController();
  const s = ctrl.getState();
  assert.equal(s.state, CONTROLLER_STATES.DESARMADO);
  assert.equal(s.controlMode, CONTROL_MODES.LOCAL);
  assert.equal(s.deadmanHeld, false);
  assert.equal(s.armDiagnostic, "Activa los sensores primero");
});

test("Modo LOCAL funciona 100% sin WSS ni login: neutral -> hold -> movimiento -> soltar -> DETENER", () => {
  const dispatched = [];
  const ctrl = createCommandController({
    stabilityMs: 250,
    onDispatchCommand: (cmd) => dispatched.push(cmd),
  });

  ctrl.iniciar({ nowMs: 100 });
  // Sin WSS ni sesión, con sensores válidos + calibrado + neutral
  ctrl.actualizar({
    orientationResult: makeOrientation(12, { isNeutral: true }),
    sensorsValid: true,
    isCalibrated: true,
    nowMs: 120,
  });

  // Simular caída de WSS: NO debe afectar Modo LOCAL
  ctrl.onChannelFailure({ source: "WSS", message: "Sin WSS", nowMs: 130 });
  assert.equal(ctrl.getState().state, CONTROLLER_STATES.DESARMADO);

  const holdRes = ctrl.setDeadmanHeld(true, { nowMs: 150 });
  assert.equal(holdRes.armed, true);
  assert.equal(ctrl.getState().state, CONTROLLER_STATES.LOCAL);

  // Inclinación estable >= 250 ms -> 1 Avanzar
  ctrl.actualizar({ orientationResult: makeOrientation(1), nowMs: 200 });
  ctrl.actualizar({ orientationResult: makeOrientation(1), nowMs: 460 });
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].physicalCode, 1);
  assert.equal(dispatched[0].mode, CONTROL_MODES.LOCAL);

  // Soltar botón mantenido -> desarma a DESARMADO y dispara 12 · DETENER local
  ctrl.setDeadmanHeld(false, { nowMs: 500 });
  assert.equal(ctrl.getState().state, CONTROLLER_STATES.DESARMADO);
  assert.equal(dispatched.length, 2);
  assert.equal(dispatched[1].physicalCode, 12);
});

test("exige postura neutral, calibración y canales disponibles antes de armar en REMOTO", () => {
  const ctrl = createCommandController();
  ctrl.setCatalog(MOCK_CATALOG);
  ctrl.iniciar({ nowMs: 100 });
  ctrl.setControlMode(CONTROL_MODES.REMOTO, { nowMs: 110 });
  ctrl.setChannels({ apiOnline: true, wsOnline: true, authenticated: true, sensorsValid: true }, { nowMs: 120 });

  // Fuera de neutral -> bloquea armado con mensaje diagnóstico preciso
  ctrl.actualizar({ orientationResult: makeOrientation(1, { isNeutral: false }), isCalibrated: true, nowMs: 125 });
  let armRes = ctrl.setDeadmanHeld(true, { nowMs: 130 });
  assert.equal(armRes.armed, false);
  assert.ok(armRes.missing[0].includes("zona neutral"));
  assert.equal(ctrl.getState().state, CONTROLLER_STATES.DESARMADO);

  // Llega muestra neutral -> permite armar en REMOTO
  ctrl.actualizar({ orientationResult: makeOrientation(12, { isNeutral: true }), isCalibrated: true, nowMs: 140 });
  armRes = ctrl.setDeadmanHeld(true, { nowMs: 150 });
  assert.equal(armRes.armed, true);
  assert.equal(ctrl.getState().state, CONTROLLER_STATES.ARMADO);
});

test("estabilidad de 250 ms, supresión de duplicados y prioridad inmediata de 12 · DETENER", () => {
  const dispatched = [];
  const ctrl = createCommandController({
    stabilityMs: 250,
    onDispatchCommand: async (cmd) => {
      dispatched.push(cmd);
      return { ok: true };
    },
  });
  ctrl.setCatalog(MOCK_CATALOG);
  ctrl.iniciar({ nowMs: 1000 });
  ctrl.setControlMode(CONTROL_MODES.REMOTO, { nowMs: 1000 });
  ctrl.setChannels({ apiOnline: true, wsOnline: true, authenticated: true, sensorsValid: true }, { nowMs: 1000 });
  ctrl.actualizar({ orientationResult: makeOrientation(12, { isNeutral: true }), isCalibrated: true, nowMs: 1000 });
  ctrl.setDeadmanHeld(true, { nowMs: 1000 });

  ctrl.actualizar({ orientationResult: makeOrientation(1), nowMs: 1100 });
  ctrl.actualizar({ orientationResult: makeOrientation(1), nowMs: 1250 });
  assert.equal(dispatched.length, 0);

  ctrl.actualizar({ orientationResult: makeOrientation(1), nowMs: 1350 });
  ctrl.actualizar({ orientationResult: makeOrientation(1), nowMs: 1500 });
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].physicalCode, 1);

  ctrl.actualizar({ orientationResult: makeOrientation(12, { conflict: true, reason: "AXIS_CONFLICT" }), nowMs: 1520 });
  assert.equal(dispatched.length, 2);
  assert.equal(dispatched[1].physicalCode, 12);
});

test("sacudida suspende inclinación, dispara 12 · DETENER a los 500 ms y exige volver a neutral antes de rearmar", () => {
  const dispatched = [];
  const ctrl = createCommandController({
    stabilityMs: 250,
    shakePulseMs: 500,
    onDispatchCommand: async (cmd) => {
      dispatched.push(cmd);
      return { ok: true };
    },
  });

  ctrl.setCatalog(MOCK_CATALOG);
  ctrl.iniciar({ nowMs: 1000 });
  ctrl.setControlMode(CONTROL_MODES.REMOTO, { nowMs: 1000 });
  ctrl.setChannels({ apiOnline: true, wsOnline: true, authenticated: true, sensorsValid: true }, { nowMs: 1000 });
  ctrl.actualizar({ orientationResult: makeOrientation(12, { isNeutral: true }), isCalibrated: true, nowMs: 1000 });
  ctrl.setDeadmanHeld(true, { nowMs: 1000 });

  ctrl.actualizar({
    orientationResult: makeOrientation(1),
    shakeResult: { detected: true, candidate: { physicalCode: 5, label: "Alzar pala", pulseMs: 500 } },
    nowMs: 1100,
  });
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].physicalCode, 5);

  ctrl.actualizar({ orientationResult: makeOrientation(1), nowMs: 1400 });
  assert.equal(dispatched.length, 1);

  ctrl.checkTimers(1600);
  assert.equal(dispatched.length, 2);
  assert.equal(dispatched[1].physicalCode, 12);
  assert.equal(ctrl.getState().state, CONTROLLER_STATES.DESARMADO);

  ctrl.actualizar({ orientationResult: makeOrientation(1), nowMs: 1650 });
  const blocked = ctrl.setDeadmanHeld(true, { nowMs: 1660 });
  assert.equal(blocked.armed, false);

  ctrl.actualizar({ orientationResult: makeOrientation(12, { isNeutral: true }), nowMs: 1700 });
  const ok = ctrl.setDeadmanHeld(true, { nowMs: 1710 });
  assert.equal(ok.armed, true);
});

test("soltar habilitación mantenida desarma e intenta 12 · DETENER solo con canal disponible", () => {
  const dispatched = [];
  const events = [];
  const ctrl = createCommandController({
    onDispatchCommand: async (cmd) => {
      dispatched.push(cmd);
      return { ok: true };
    },
    onEvent: (e) => events.push(e),
  });

  ctrl.setCatalog(MOCK_CATALOG);
  ctrl.iniciar({ nowMs: 100 });
  ctrl.setControlMode(CONTROL_MODES.REMOTO, { nowMs: 100 });
  ctrl.setChannels({ apiOnline: true, wsOnline: true, authenticated: true, sensorsValid: true }, { nowMs: 100 });
  ctrl.actualizar({ orientationResult: makeOrientation(12, { isNeutral: true }), isCalibrated: true, nowMs: 100 });
  ctrl.setDeadmanHeld(true, { nowMs: 100 });

  ctrl.setDeadmanHeld(false, { nowMs: 200 });
  assert.equal(ctrl.getState().state, CONTROLLER_STATES.DESARMADO);
  assert.equal(dispatched.at(-1)?.physicalCode, 12);

  ctrl.actualizar({ orientationResult: makeOrientation(12, { isNeutral: true }), nowMs: 300 });
  ctrl.setDeadmanHeld(true, { nowMs: 300 });
  const countBefore = dispatched.length;
  ctrl.setChannels({ apiOnline: false }, { nowMs: 400 });
  assert.equal(ctrl.getState().state, CONTROLLER_STATES.DESARMADO);
  assert.equal(dispatched.length, countBefore);
  assert.ok(events.some((e) => e.type === "stop_skipped_no_channel"));
});

test("desarme inmediato ante muestra atrasada, visibilitychange e invalidación de respuestas HTTP tardías", async () => {
  let resolveSlowHttp;
  const dispatched = [];
  const events = [];

  const ctrl = createCommandController({
    stabilityMs: 100,
    onDispatchCommand: (cmd) => {
      dispatched.push(cmd);
      if (cmd.physicalCode === 1) {
        return new Promise((resolve) => {
          resolveSlowHttp = resolve;
        });
      }
      return Promise.resolve({ ok: true });
    },
    onEvent: (e) => events.push(e),
  });

  ctrl.setCatalog(MOCK_CATALOG);
  ctrl.iniciar({ nowMs: 1000 });
  ctrl.setControlMode(CONTROL_MODES.REMOTO, { nowMs: 1000 });
  ctrl.setChannels({ apiOnline: true, wsOnline: true, authenticated: true, sensorsValid: true }, { nowMs: 1000 });
  ctrl.actualizar({ orientationResult: makeOrientation(12, { isNeutral: true }), isCalibrated: true, nowMs: 1000 });
  ctrl.setDeadmanHeld(true, { nowMs: 1000 });

  ctrl.actualizar({ orientationResult: makeOrientation(1), nowMs: 1050 });
  ctrl.actualizar({ orientationResult: makeOrientation(1), nowMs: 1200 });
  assert.equal(ctrl.getState().state, CONTROLLER_STATES.ENVIANDO);

  ctrl.onVisibilityHidden({ nowMs: 1250 });
  assert.equal(ctrl.getState().state, CONTROLLER_STATES.DESARMADO);
  assert.equal(dispatched.at(-1)?.physicalCode, 12);

  resolveSlowHttp({ ok: true });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(ctrl.getState().state, CONTROLLER_STATES.DESARMADO);
  assert.ok(events.some((e) => e.type === "late_response_ignored"));

  ctrl.actualizar({ orientationResult: makeOrientation(12, { isNeutral: true }), nowMs: 1300 });
  ctrl.setDeadmanHeld(true, { nowMs: 1300 });
  assert.equal(ctrl.getState().state, CONTROLLER_STATES.ARMADO);
  ctrl.actualizar({ orientationResult: makeOrientation(12, { isValid: false, reason: "SAMPLE_STALE" }), stale: true, nowMs: 1400 });
  assert.equal(ctrl.getState().state, CONTROLLER_STATES.DESARMADO);
});

test("fallo REST/WSS en REMOTO desarma a ERROR y no reproduce comandos tras reconectar", async () => {
  const dispatched = [];
  const ctrl = createCommandController({
    stabilityMs: 100,
    onDispatchCommand: async (cmd) => {
      dispatched.push(cmd);
      return { ok: true };
    },
  });

  ctrl.setCatalog(MOCK_CATALOG);
  ctrl.iniciar({ nowMs: 100 });
  ctrl.setControlMode(CONTROL_MODES.REMOTO, { nowMs: 100 });
  ctrl.setChannels({ apiOnline: true, wsOnline: true, authenticated: true, sensorsValid: true }, { nowMs: 100 });
  ctrl.actualizar({ orientationResult: makeOrientation(12, { isNeutral: true }), isCalibrated: true, nowMs: 100 });
  ctrl.setDeadmanHeld(true, { nowMs: 100 });

  ctrl.onChannelFailure({ source: "WSS", message: "Socket cerrado", nowMs: 200 });
  assert.equal(ctrl.getState().state, CONTROLLER_STATES.ERROR);
  assert.equal(dispatched.at(-1)?.physicalCode, 12);

  const countOnError = dispatched.length;
  ctrl.setChannels({ wsOnline: true }, { nowMs: 300 });
  assert.equal(ctrl.getState().state, CONTROLLER_STATES.ERROR);
  assert.equal(dispatched.length, countOnError);

  ctrl.clearError({ nowMs: 350 });
  assert.equal(ctrl.getState().state, CONTROLLER_STATES.DESARMADO);
});

test("sacudida continua (pulseMs=0) mantiene 5 · Alzar pala activo hasta que se suelta el botón", () => {
  const dispatched = [];
  const ctrl = createCommandController({
    stabilityMs: 250,
    shakePulseMs: 0,
    onDispatchCommand: (cmd) => dispatched.push(cmd),
  });

  ctrl.iniciar({ nowMs: 1000 });
  ctrl.actualizar({
    orientationResult: makeOrientation(12, { isNeutral: true }),
    sensorsValid: true,
    isCalibrated: true,
    nowMs: 1000,
  });
  ctrl.setDeadmanHeld(true, { nowMs: 1000 });

  // Dispara sacudida arriba con pulseMs=0
  ctrl.actualizar({
    orientationResult: makeOrientation(12, { isNeutral: true }),
    shakeResult: { detected: true, candidate: { physicalCode: 5, label: "Alzar pala", pulseMs: 0 } },
    nowMs: 1100,
  });
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].physicalCode, 5);

  // Tras 1000 ms manteniendo pulsado: NO debe auto-detenerse ni desarmar
  ctrl.actualizar({ orientationResult: makeOrientation(1), nowMs: 1600 });
  ctrl.checkTimers(2100);
  assert.equal(dispatched.length, 1);
  assert.equal(ctrl.getState().state, CONTROLLER_STATES.LOCAL);
  assert.equal(ctrl.getState().deadmanHeld, true);

  // Solo al soltar el botón se detiene con 12 · DETENER
  ctrl.setDeadmanHeld(false, { nowMs: 2200 });
  assert.equal(dispatched.length, 2);
  assert.equal(dispatched[1].physicalCode, 12);
  assert.equal(ctrl.getState().state, CONTROLLER_STATES.DESARMADO);
});

test("utilidades de diagnóstico WSS enmascaran JWT y traducen códigos de cierre", () => {
  assert.equal(
    maskWsTokenUrl("wss://grua-abraham.duckdns.org/ws/vehiculo/1?token=eyJabc.123.xyz"),
    "wss://grua-abraham.duckdns.org/ws/vehiculo/1?token=***"
  );
  assert.ok(describeWsCloseCode(4401, "Token JWT requerido").includes("Token JWT"));
  assert.ok(describeWsCloseCode(1006, "").includes("1006"));
});

test("extractTokenFromAuthResponse y resolveWsUrl extraen token y construyen ruta WSS real", () => {
  const ext = extractTokenFromAuthResponse({
    access_token: "jwt.part1.part2",
    refresh_token: "ref.123",
    token_type: "bearer",
  });
  assert.equal(ext.tokenField, "access_token");
  assert.equal(ext.token, "jwt.part1.part2");
  assert.equal(ext.refreshToken, "ref.123");

  const fullUrl = resolveWsUrl({
    wsBaseUrl: "wss://grua-abraham.duckdns.org",
    pathTemplate: "/ws/vehiculo/{vehicleId}",
    vehicleId: 1,
    token: "abc+123/xyz=",
  });
  assert.equal(
    fullUrl,
    "wss://grua-abraham.duckdns.org/ws/vehiculo/1?token=abc%2B123%2Fxyz%3D"
  );
  assert.equal(
    maskWsTokenUrl(fullUrl),
    "wss://grua-abraham.duckdns.org/ws/vehiculo/1?token=***"
  );
});
