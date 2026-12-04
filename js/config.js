/**
 * Configuración centralizada del laboratorio de Electrónica Sensorial IoT (practica-5-2-sensores-iot).
 * Cero secretos, credenciales, tokens JWT ni claves AWS/RDS.
 */

export const APP_CONFIG = Object.freeze({
  appName: "Sensor Lab · Grúa RC IoT",
  appSubtitle: "Práctica 5.2 · Electrónica Sensorial para IoT",
  footerCredit: "Desarrollado por Abraham Falcon Recinas · Práctica 5.2 Electrónica Sensorial IoT · 2026",

  // Infraestructura AWS en producción (HTTPS / WSS)
  apiBaseUrl: "https://grua-abraham.duckdns.org",
  wsBaseUrl: "wss://grua-abraham.duckdns.org",
  wsPathTemplate: "/ws/vehiculo/{vehicleId}",
  wsTokenQueryParam: "token",

  defaultVehicleId: 1,
  defaultVehicleModel: "MOD-GRUA-12F",
  httpTimeoutMs: 10000,
  healthPollMs: 15000,
  wsHeartbeatMs: 25000,
  wsReconnectMaxAttempts: 5,
  wsReconnectBaseMs: 1000,
  wsReconnectMaxMs: 16000,
  consoleMaxEntries: 80,

  bootstrapVersion: "5.3.3",

  // Umbrales iniciales ajustables de orientación (inclinación y rotación)
  orientationDefaults: Object.freeze({
    tractionDeadzoneDeg: 10,
    cabinDeadzoneDeg: 15,
    hysteresisDeg: 3,
    smoothingAlpha: 0.35,
    dominanceRatio: 1.5,
    gimbalWarningBetaDeg: 75,
    invertAlpha: false,
    invertBeta: false,
    invertGamma: false,
  }),

  // Umbrales iniciales ajustables de sacudida vertical (suavizados para uso cómodo en mano)
  shakeDefaults: Object.freeze({
    thresholdMs2: 3.0,
    brakeThresholdRatio: 0.35,
    minWindowMs: 60,
    maxWindowMs: 450,
    cooldownMs: 800,
    pulseMs: 500,
    minVerticalRatio: 0.5,
  }),

  // Temporizadores y reglas del controlador determinista
  controllerDefaults: Object.freeze({
    stabilityMs: 250,
    sampleStaleMs: 1500,
    desktopDetectMs: 1500,
    shakePulseMs: 500,
  }),

  stopPhysicalCode: 12,
  criticalPhysicalCodes: Object.freeze([11, 13, 14]),
  tactileAuxiliaryCodes: Object.freeze([9, 10, 11, 13, 14]),
});

/**
 * Catálogo físico real de referencia para MOD-GRUA-12F obtenido de GET /api/public/modelos.
 * En modo LOCAL sirve como etiqueta descriptiva; en modo REMOTO se resuelve siempre
 * contra el catálogo autenticado de GET /api/vehiculos/{id}/comandos.
 */
export const MOD_GRUA_12F_REFERENCE = Object.freeze([
  { codigo_fisico: 1, nombre: "Avanzar", descripcion: "Desplazamiento hacia adelante", permite_temporizado: 1, permitido_invitado: 1, activo: 1 },
  { codigo_fisico: 2, nombre: "Retroceder", descripcion: "Desplazamiento hacia atrás", permite_temporizado: 1, permitido_invitado: 1, activo: 1 },
  { codigo_fisico: 3, nombre: "Girar derecha", descripcion: "Rotación de plataforma/cabina a la derecha", permite_temporizado: 1, permitido_invitado: 1, activo: 1 },
  { codigo_fisico: 4, nombre: "Girar izquierda", descripcion: "Rotación de plataforma/cabina a la izquierda", permite_temporizado: 1, permitido_invitado: 1, activo: 1 },
  { codigo_fisico: 5, nombre: "Alzar pala", descripcion: "Elevación del brazo / pala mecánica", permite_temporizado: 1, permitido_invitado: 1, activo: 1 },
  { codigo_fisico: 6, nombre: "Bajar pala", descripcion: "Descenso del brazo / pala mecánica", permite_temporizado: 1, permitido_invitado: 1, activo: 1 },
  { codigo_fisico: 7, nombre: "Diagonal derecha", descripcion: "Giro/avance de orugas a la derecha", permite_temporizado: 1, permitido_invitado: 1, activo: 1 },
  { codigo_fisico: 8, nombre: "Diagonal izquierda", descripcion: "Giro/avance de orugas a la izquierda", permite_temporizado: 1, permitido_invitado: 1, activo: 1 },
  { codigo_fisico: 9, nombre: "Luces", descripcion: "Activación/desactivación de luces LED", permite_temporizado: 0, permitido_invitado: 1, activo: 1 },
  { codigo_fisico: 10, nombre: "Sonido", descripcion: "Activación de claxon / sonido", permite_temporizado: 0, permitido_invitado: 1, activo: 1 },
  { codigo_fisico: 11, nombre: "Demo fábrica", descripcion: "Disparo de rutina de demostración fábrica", permite_temporizado: 0, permitido_invitado: 0, activo: 1 },
  { codigo_fisico: 12, nombre: "Detener", descripcion: "Paro general de emergencia (prioridad absoluta)", permite_temporizado: 0, permitido_invitado: 1, activo: 1 },
  { codigo_fisico: 13, nombre: "Encender", descripcion: "Encendido principal de electrónica", permite_temporizado: 0, permitido_invitado: 0, activo: 1 },
  { codigo_fisico: 14, nombre: "Apagar", descripcion: "Apagado principal de electrónica", permite_temporizado: 0, permitido_invitado: 0, activo: 1 },
]);

/**
 * Mapa explícito de acciones sensoriales hacia los códigos físicos reales de MOD-GRUA-12F.
 */
export const SENSOR_COMMAND_MAPPING = Object.freeze({
  forward: 1,     // Δβ <= -10° (inclinar adelante) -> 1 · Avanzar
  backward: 2,    // Δβ >= +10° (inclinar atrás)    -> 2 · Retroceder
  cabinRight: 3,  // Δα <= -15° (rotar derecha)     -> 3 · Girar derecha
  cabinLeft: 4,   // Δα >= +15° (rotar izquierda)   -> 4 · Girar izquierda
  liftUp: 5,      // Sacudida vertical arriba       -> 5 · Alzar pala
  liftDown: 6,    // Sacudida vertical abajo        -> 6 · Bajar pala
  trackRight: 7,  // Δγ >= +10° (inclinar derecha)  -> 7 · Diagonal derecha
  trackLeft: 8,   // Δγ <= -10° (inclinar izq.)     -> 8 · Diagonal izquierda
  stop: 12,       // Neutral / conflicto / paro     -> 12 · Detener
});
