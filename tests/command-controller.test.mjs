import test from "node:test";
import assert from "node:assert/strict";
import {
  CONTROL_MODES,
  CONTROLLER_STATES,
  createCommandController,
} from "../js/command-controller.js";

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
  };
}

test("inicia siempre en DESARMADO y modo LOCAL", () => {
  const ctrl = createCommandController();
  const s = ctrl.getState();
  assert.equal(s.state, CONTROLLER_STATES.DESARMADO);
  assert.equal(s.controlMode, CONTROL_MODES.LOCAL);
  assert.equal(s.deadmanHeld, false);
});

test("exige postura neutral y canales disponibles antes de armar en REMOTO", () => {
  const ctrl = createCommandController();
  ctrl.setCatalog(MOCK_CATALOG);
  ctrl.iniciar({ nowMs: 100 });
  ctrl.setControlMode(CONTROL_MODES.REMOTO, { nowMs: 110 });
  ctrl.setChannels({ apiOnline: true, wsOnline: true, authenticated: true, sensorsValid: true }, { nowMs: 120 });

  // No está en neutral aún -> bloquea armado
  let armRes = ctrl.setDeadmanHeld(true, { nowMs: 130 });
  assert.equal(armRes.armed, false);
  assert.ok(armRes.missing.includes("Postura neutral"));
  assert.equal(ctrl.getState().state, CONTROLLER_STATES.DESARMADO);

  // Llega muestra neutral -> permite armar
  ctrl.actualizar({ orientationResult: makeOrientation(12, { isNeutral: true }), nowMs: 140 });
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
  ctrl.actualizar({ orientationResult: makeOrientation(12, { isNeutral: true }), nowMs: 1000 });
  ctrl.setDeadmanHeld(true, { nowMs: 1000 });

  // Candidato 1 Avanzar en t=1100, t=1250 (<250 ms) no envía todavía
  ctrl.actualizar({ orientationResult: makeOrientation(1), nowMs: 1100 });
  ctrl.actualizar({ orientationResult: makeOrientation(1), nowMs: 1250 });
  assert.equal(dispatched.length, 0);

  // En t=1350 (>=250 ms) dispara una sola vez
  ctrl.actualizar({ orientationResult: makeOrientation(1), nowMs: 1350 });
  ctrl.actualizar({ orientationResult: makeOrientation(1), nowMs: 1500 });
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].physicalCode, 1);

  // Conflicto entre ejes dispara 12 · DETENER de inmediato sin esperar 250 ms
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
  ctrl.actualizar({ orientationResult: makeOrientation(12, { isNeutral: true }), nowMs: 1000 });
  ctrl.setDeadmanHeld(true, { nowMs: 1000 });

  // Detecta sacudida arriba -> 5 Alzar pala en t=1100
  ctrl.actualizar({
    orientationResult: makeOrientation(1), // incluso si hubiera inclinación, debe suspenderse
    shakeResult: { detected: true, candidate: { physicalCode: 5, label: "Alzar pala", pulseMs: 500 } },
    nowMs: 1100,
  });
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].physicalCode, 5);

  // Durante el pulso (t=1400) la inclinación sigue suspendida
  ctrl.actualizar({ orientationResult: makeOrientation(1), nowMs: 1400 });
  assert.equal(dispatched.length, 1);

  // Al cumplir 500 ms (t=1600) dispara 12 · DETENER automático y desarma
  ctrl.checkTimers(1600);
  assert.equal(dispatched.length, 2);
  assert.equal(dispatched[1].physicalCode, 12);
  assert.equal(ctrl.getState().state, CONTROLLER_STATES.DESARMADO);

  // Intentar rearmar sin volver a neutral falla
  ctrl.actualizar({ orientationResult: makeOrientation(1), nowMs: 1650 });
  const blocked = ctrl.setDeadmanHeld(true, { nowMs: 1660 });
  assert.equal(blocked.armed, false);

  // Al regresar a neutral, ya permite rearmar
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
  ctrl.actualizar({ orientationResult: makeOrientation(12, { isNeutral: true }), nowMs: 100 });
  ctrl.setDeadmanHeld(true, { nowMs: 100 });

  // Con canal disponible: soltar envía 12 · DETENER remoto
  ctrl.setDeadmanHeld(false, { nowMs: 200 });
  assert.equal(ctrl.getState().state, CONTROLLER_STATES.DESARMADO);
  assert.equal(dispatched.at(-1)?.physicalCode, 12);

  // Rearmar y luego simular pérdida de API/red antes de desarme: NO afirma paro remoto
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
  ctrl.actualizar({ orientationResult: makeOrientation(12, { isNeutral: true }), nowMs: 1000 });
  ctrl.setDeadmanHeld(true, { nowMs: 1000 });

  // Despacha comando 1 (queda pendiente -> estado ENVIANDO)
  ctrl.actualizar({ orientationResult: makeOrientation(1), nowMs: 1050 });
  ctrl.actualizar({ orientationResult: makeOrientation(1), nowMs: 1200 });
  assert.equal(ctrl.getState().state, CONTROLLER_STATES.ENVIANDO);

  // Pantalla oculta desarma de inmediato e incrementa epoch
  ctrl.onVisibilityHidden({ nowMs: 1250 });
  assert.equal(ctrl.getState().state, CONTROLLER_STATES.DESARMADO);
  assert.equal(dispatched.at(-1)?.physicalCode, 12);

  // Respuesta tardía de HTTP del comando 1 llega después: debe ignorarse y no volver a ARMADO
  resolveSlowHttp({ ok: true });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(ctrl.getState().state, CONTROLLER_STATES.DESARMADO);
  assert.ok(events.some((e) => e.type === "late_response_ignored"));

  // Muestra atrasada (stale) también desarma
  ctrl.actualizar({ orientationResult: makeOrientation(12, { isNeutral: true }), nowMs: 1300 });
  ctrl.setDeadmanHeld(true, { nowMs: 1300 });
  assert.equal(ctrl.getState().state, CONTROLLER_STATES.ARMADO);
  ctrl.actualizar({ orientationResult: makeOrientation(12, { isValid: false, reason: "SAMPLE_STALE" }), stale: true, nowMs: 1400 });
  assert.equal(ctrl.getState().state, CONTROLLER_STATES.DESARMADO);
});

test("fallo REST/WSS desarma a ERROR y no reproduce comandos tras reconectar", async () => {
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
  ctrl.actualizar({ orientationResult: makeOrientation(12, { isNeutral: true }), nowMs: 100 });
  ctrl.setDeadmanHeld(true, { nowMs: 100 });

  // Fallo WSS -> desarma a ERROR y envía 12 · DETENER por REST (API aún online)
  ctrl.onChannelFailure({ source: "WSS", message: "Socket cerrado", nowMs: 200 });
  assert.equal(ctrl.getState().state, CONTROLLER_STATES.ERROR);
  assert.equal(dispatched.at(-1)?.physicalCode, 12);

  const countOnError = dispatched.length;
  // Al reconectar WSS no debe rearmarse solo ni reproducir comandos
  ctrl.setChannels({ wsOnline: true }, { nowMs: 300 });
  assert.equal(ctrl.getState().state, CONTROLLER_STATES.ERROR);
  assert.equal(dispatched.length, countOnError);

  ctrl.clearError({ nowMs: 350 });
  assert.equal(ctrl.getState().state, CONTROLLER_STATES.DESARMADO);
});
