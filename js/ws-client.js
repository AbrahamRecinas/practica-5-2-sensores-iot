/**
 * Cliente WebSocket seguro (WSS) para operador (/ws/vehiculo/{id_vehiculo}).
 * - Diagnóstico transparente: expone readyState (CONNECTING/OPEN/CLOSING/CLOSED),
 *   URL enmascarada (?token=***), código de cierre (1006, 1008, 4001, 4003, 4401, 4403, 4404) y motivo.
 * - Heartbeat {"evento":"PING"} cada 25 s y registro de PONG.
 * - Reconexión exponencial acotada; cancela reintentos ante rechazo de autenticación/permisos.
 * - Filtrado estricto por id_vehiculo y correlación HTTP↔WSS.
 */

export const WS_READY_STATES = Object.freeze(["CONNECTING", "OPEN", "CLOSING", "CLOSED"]);

const NON_RETRYABLE_CLOSE_CODES = new Set([1008, 4001, 4003, 4401, 4403, 4404]);

/**
 * Traduce códigos estándar y personalizados de cierre WebSocket a diagnóstico legible.
 */
export function describeWsCloseCode(code, reason = "") {
  const cleanReason = reason ? ` (${reason})` : "";
  switch (Number(code)) {
    case 1000:
      return `Cierre normal${cleanReason}`;
    case 1006:
      return `Cierre anormal 1006: red, TLS, proxy Caddy o ruta WSS inalcanzable${cleanReason}`;
    case 1008:
      return `Rechazo de política 1008${cleanReason}`;
    case 4001:
    case 4401:
      return `Token JWT requerido, inválido o expirado (${code})${cleanReason}`;
    case 4003:
    case 4403:
      return `Permisos insuficientes o acceso revocado (${code})${cleanReason}`;
    case 4404:
      return `Vehículo no encontrado o inactivo (${code})${cleanReason}`;
    default:
      return `Código ${code || "desconocido"}${cleanReason}`;
  }
}

export function maskWsTokenUrl(rawUrl) {
  return String(rawUrl || "").replace(/([?&]token=)[^&]+/i, "$1***");
}

/**
 * Construye la URL WSS final resolviendo {vehicleId} / {id_vehiculo} y adjuntando ?token=<JWT>.
 */
export function resolveWsUrl({
  wsBaseUrl,
  pathTemplate = "/ws/vehiculo/{vehicleId}",
  tokenQueryParam = "token",
  vehicleId,
  token = null,
  customPath = null,
}) {
  const vid = String(vehicleId);
  const rawPath = (customPath || pathTemplate || "/ws/vehiculo/{vehicleId}").trim();
  const hasTokenPlaceholder = rawPath.includes("{token}");
  let resolvedPath = rawPath.replace(/\{(?:vehicleId|id_vehiculo)\}/g, vid);
  if (hasTokenPlaceholder) {
    resolvedPath = resolvedPath.replace(/\{token\}/g, token ? encodeURIComponent(token) : "");
  }

  const fullUrl =
    resolvedPath.startsWith("wss://") || resolvedPath.startsWith("ws://")
      ? resolvedPath
      : `${wsBaseUrl}${resolvedPath.startsWith("/") ? "" : "/"}${resolvedPath}`;

  if (!fullUrl.startsWith("wss://")) {
    throw new Error("Solo se permiten conexiones WebSocket cifradas (wss://).");
  }

  const url = new URL(fullUrl);
  if (token && tokenQueryParam && !url.searchParams.has(tokenQueryParam)) {
    url.searchParams.set(tokenQueryParam, token);
  }
  return url.toString();
}

export function createWsClient({
  wsBaseUrl,
  pathTemplate = "/ws/vehiculo/{vehicleId}",
  tokenQueryParam = "token",
  heartbeatMs = 25000,
  maxReconnectAttempts = 5,
  reconnectBaseMs = 1000,
  reconnectMaxMs = 16000,
  onStatusChange,
  onMessageEvent,
  onUnexpectedClose,
  onLog,
}) {
  let socket = null;
  let reconnectTimer = null;
  let heartbeatTimer = null;
  let reconnectAttempt = 0;
  let manualClose = false;
  let activeConfig = null; // { vehicleId, token, customPath }
  let status = "disconnected";
  let maskedUrl = "";
  let lastCloseCode = null;
  let lastCloseReason = "";
  let lastPongAtMs = null;

  function log(level, message) {
    if (typeof onLog === "function") onLog(level, message);
  }

  function getReadyStateName() {
    if (!socket) return "CLOSED";
    return WS_READY_STATES[socket.readyState] || "CLOSED";
  }

  function getDiagnostics() {
    return {
      status,
      connected: status === "connected",
      readyStateName: getReadyStateName(),
      maskedUrl,
      lastCloseCode,
      lastCloseReason,
      lastPongAtMs,
      reconnectAttempt,
      maxReconnectAttempts,
    };
  }

  function setStatus(nextStatus, detail = "") {
    status = nextStatus;
    if (typeof onStatusChange === "function") {
      onStatusChange({
        status: nextStatus,
        connected: nextStatus === "connected",
        detail,
        diagnostics: getDiagnostics(),
      });
    }
  }

  function buildWsUrl({ vehicleId, token, customPath }) {
    return resolveWsUrl({
      wsBaseUrl,
      pathTemplate,
      tokenQueryParam,
      vehicleId,
      token,
      customPath,
    });
  }

  function clearReconnectTimer() {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function clearHeartbeatTimer() {
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  function startHeartbeat() {
    clearHeartbeatTimer();
    heartbeatTimer = setInterval(() => {
      if (socket && socket.readyState === WebSocket.OPEN) {
        try {
          socket.send(JSON.stringify({ evento: "PING" }));
        } catch {
          // noop
        }
      }
    }, heartbeatMs);
  }

  function connect({ vehicleId, token = null, customPath = null }) {
    disconnect({ silent: true });
    manualClose = false;
    reconnectAttempt = 0;
    lastCloseCode = null;
    lastCloseReason = "";
    activeConfig = { vehicleId: Number(vehicleId), token, customPath };
    openSocket();
  }

  function openSocket() {
    if (!activeConfig) return;
    let url;
    try {
      url = buildWsUrl(activeConfig);
    } catch (err) {
      maskedUrl = "";
      setStatus("error", err.message);
      log("error", `URL WSS inválida: ${err.message}`);
      return;
    }

    maskedUrl = maskWsTokenUrl(url);
    try {
      socket = new WebSocket(url);
    } catch (err) {
      setStatus("error", err?.message || "No se pudo instanciar WebSocket");
      log("error", `Fallo al crear WebSocket (${maskedUrl}): ${err?.message || "Error"}`);
      scheduleReconnect("WS_INIT_ERROR");
      return;
    }

    setStatus("connecting", `Conectando WSS (${getReadyStateName()})...`);
    log("info", `WSS [${getReadyStateName()}] → ${maskedUrl}`);

    socket.addEventListener("open", () => {
      reconnectAttempt = 0;
      setStatus("connected", `OPEN · unidad #${activeConfig.vehicleId}`);
      startHeartbeat();
      log("success", `WSS [${getReadyStateName()}] conectado en ${maskedUrl}`);
    });

    socket.addEventListener("message", (event) => {
      const normalized = parseAndNormalizeWsMessage(event.data, activeConfig.vehicleId);
      if (!normalized) return;

      if (normalized.eventType === "PONG") {
        lastPongAtMs = Date.now();
        setStatus(status, `OPEN · PONG recibido`);
      }

      if (normalized.ignoredByVehicleFilter) {
        log("info", `Evento WSS ignorado (pertenece a vehículo #${normalized.vehicleId}).`);
        return;
      }

      if (typeof onMessageEvent === "function") {
        onMessageEvent(normalized);
      }
    });

    socket.addEventListener("error", () => {
      const stateName = getReadyStateName();
      log("error", `Error en socket WSS [estado=${stateName}] (${maskedUrl}).`);
      if (status !== "connected") {
        setStatus("error", `Error WSS (${stateName})`);
      }
    });

    socket.addEventListener("close", (event) => {
      const code = event.code;
      const reason = event.reason || "";
      const diagnostic = describeWsCloseCode(code, reason);
      socket = null;
      clearHeartbeatTimer();
      lastCloseCode = code;
      lastCloseReason = reason;

      if (manualClose) {
        setStatus("disconnected", "CLOSED (manual)");
        return;
      }

      log("warn", `WSS [CLOSED] ${diagnostic}`);
      setStatus("disconnected", `CLOSED (${code})`);

      if (typeof onUnexpectedClose === "function") {
        onUnexpectedClose({ code, reason, diagnostic });
      }

      if (NON_RETRYABLE_CLOSE_CODES.has(code)) {
        setStatus("error", diagnostic);
        log("error", `Reconexión WSS detenida: ${diagnostic}`);
        return;
      }

      scheduleReconnect(`WS_CLOSE_${code}`);
    });
  }

  function scheduleReconnect(trigger) {
    if (manualClose || !activeConfig) return;
    if (reconnectAttempt >= maxReconnectAttempts) {
      setStatus("error", `Límite de reconexión (${maxReconnectAttempts})`);
      log("error", `WSS agotó ${maxReconnectAttempts} intentos de reconexión (${trigger}).`);
      return;
    }

    reconnectAttempt += 1;
    const delay = Math.min(reconnectBaseMs * 2 ** (reconnectAttempt - 1), reconnectMaxMs);
    setStatus("reconnecting", `Reintento ${reconnectAttempt}/${maxReconnectAttempts} en ${delay} ms`);
    log("warn", `Reconexión WSS #${reconnectAttempt}/${maxReconnectAttempts} en ${delay} ms...`);

    clearReconnectTimer();
    reconnectTimer = setTimeout(() => {
      if (!manualClose && activeConfig) {
        openSocket();
      }
    }, delay);
  }

  function disconnect({ silent = false } = {}) {
    manualClose = true;
    clearReconnectTimer();
    clearHeartbeatTimer();
    activeConfig = null;
    if (socket) {
      try {
        socket.close(1000, "Cierre controlado por cliente");
      } catch {
        // noop
      }
      socket = null;
    }
    if (!silent) {
      setStatus("disconnected", "Desconectado");
      log("info", "Canal WSS desconectado manualmente.");
    }
  }

  return {
    connect,
    disconnect,
    isConnected: () => status === "connected",
    getStatus: () => status,
    getDiagnostics,
  };
}

/**
 * Normaliza un mensaje JSON WSS y filtra estrictamente por vehicleId.
 */
export function parseAndNormalizeWsMessage(rawData, expectedVehicleId) {
  let payload;
  try {
    payload = typeof rawData === "string" ? JSON.parse(rawData) : rawData;
  } catch {
    return {
      rawText: String(rawData ?? "").slice(0, 300),
      eventType: "RAW_TEXT",
      vehicleId: expectedVehicleId,
      ignoredByVehicleFilter: false,
      idHistorial: null,
      idComando: null,
      codigoFisico: null,
      nombre: "Mensaje no JSON",
      timestamp: new Date().toISOString(),
      deviceConnected: null,
      hardwareConfirmed: false,
      note: "Evento WSS recibido (no confirma movimiento físico del ESP8266).",
    };
  }

  if (!payload || typeof payload !== "object") return null;

  const eventVehicleId =
    payload.id_vehiculo ?? payload.vehiculo_id ?? payload.vehicle_id ?? payload.data?.id_vehiculo ?? null;

  if (
    eventVehicleId !== null &&
    expectedVehicleId !== null &&
    Number(eventVehicleId) !== Number(expectedVehicleId)
  ) {
    return {
      vehicleId: Number(eventVehicleId),
      ignoredByVehicleFilter: true,
    };
  }

  const eventType = String(
    payload.evento ?? payload.tipo ?? payload.event ?? payload.type ?? "EVENTO_WSS"
  );
  const idHistorial = payload.id_historial ?? payload.data?.id_historial ?? null;
  const idComando = payload.id_comando ?? payload.comando_id ?? payload.data?.id_comando ?? null;
  const codigoFisico =
    payload.codigo_fisico ?? payload.codigo ?? payload.code ?? payload.data?.codigo_fisico ?? null;
  const nombre =
    payload.comando ?? payload.nombre ?? payload.movimiento ?? payload.motivo ?? payload.detail ?? eventType;
  const timestamp = payload.timestamp ?? payload.fecha ?? payload.ts ?? new Date().toISOString();
  const deviceConnected =
    typeof payload.dispositivo_conectado === "boolean"
      ? payload.dispositivo_conectado
      : typeof payload.conectado === "boolean"
      ? payload.conectado
      : typeof payload.estado?.conectado === "boolean"
      ? payload.estado.conectado
      : null;

  const explicitHwAck = Boolean(
    payload.hardware_ack === true ||
      payload.ack_fisico === true ||
      /HARDWARE_ACK|DEVICE_ACK/i.test(eventType)
  );

  return {
    raw: payload,
    eventType,
    vehicleId: eventVehicleId !== null ? Number(eventVehicleId) : expectedVehicleId,
    ignoredByVehicleFilter: false,
    idHistorial: idHistorial !== null ? Number(idHistorial) : null,
    idComando: idComando !== null ? Number(idComando) : null,
    codigoFisico: codigoFisico !== null ? Number(codigoFisico) : null,
    nombre: String(nombre),
    timestamp: String(timestamp),
    deviceConnected,
    hardwareConfirmed: explicitHwAck,
    note: explicitHwAck
      ? "Confirmación física reportada por dispositivo."
      : "Evento difundido por servidor AWS (NO confirma movimiento físico del ESP8266).",
  };
}

/**
 * Correlaciona una aceptación HTTP reciente con un evento WSS entrante
 * por id_historial, id_comando o codigo_fisico dentro de una ventana temporal.
 */
export function correlateWsWithHttp(wsEvent, lastHttpAccepted, maxWindowMs = 8000) {
  if (!wsEvent || !lastHttpAccepted) return { correlated: false, matchBy: null };

  if (
    wsEvent.idHistorial !== null &&
    lastHttpAccepted.idHistorial !== null &&
    Number(wsEvent.idHistorial) === Number(lastHttpAccepted.idHistorial)
  ) {
    return { correlated: true, matchBy: "id_historial" };
  }

  const sameCode =
    wsEvent.codigoFisico !== null &&
    lastHttpAccepted.codigoFisico !== null &&
    Number(wsEvent.codigoFisico) === Number(lastHttpAccepted.codigoFisico);
  const sameCmd =
    wsEvent.idComando !== null &&
    lastHttpAccepted.idComando !== null &&
    Number(wsEvent.idComando) === Number(lastHttpAccepted.idComando);

  if (sameCode || sameCmd) {
    const httpTime = Number(lastHttpAccepted.acceptedAtMs || 0);
    const wsTime = Date.parse(wsEvent.timestamp) || Date.now();
    if (Math.abs(wsTime - httpTime) <= maxWindowMs || Date.now() - httpTime <= maxWindowMs) {
      return { correlated: true, matchBy: sameCmd ? "id_comando+hora" : "codigo_fisico+hora" };
    }
  }

  return { correlated: false, matchBy: null };
}
