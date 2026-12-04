/**
 * Cliente WebSocket seguro (WSS) para operador (/ws/vehiculo/{id_vehiculo}).
 * - Reconexión exponencial con límite de intentos (sin reintentar ante 1008/4001/4003/4401/4403).
 * - Heartbeat {"evento":"PING"} cada 25 s para mantener vivo WSS detrás de Caddy.
 * - Filtrado estricto por id_vehiculo y correlación HTTP↔WSS diferenciando
 *   evento difundido por backend vs confirmación física del ESP8266.
 */

export function createWsClient({
  wsBaseUrl,
  pathTemplate = "/ws/vehiculo/{id_vehiculo}",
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

  function log(level, message) {
    if (typeof onLog === "function") onLog(level, message);
  }

  function setStatus(nextStatus, detail = "") {
    status = nextStatus;
    if (typeof onStatusChange === "function") {
      onStatusChange({ status: nextStatus, connected: nextStatus === "connected", detail });
    }
  }

  function buildWsUrl({ vehicleId, token, customPath }) {
    const rawPath = (customPath || pathTemplate || "/ws/vehiculo/{id_vehiculo}").trim();
    const resolvedPath = rawPath.replace("{id_vehiculo}", String(vehicleId));
    const fullUrl = resolvedPath.startsWith("wss://")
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

  function connect({ vehicleId, token, customPath = null }) {
    disconnect({ silent: true });
    manualClose = false;
    reconnectAttempt = 0;
    activeConfig = { vehicleId: Number(vehicleId), token, customPath };
    openSocket();
  }

  function openSocket() {
    if (!activeConfig) return;
    let url;
    try {
      url = buildWsUrl(activeConfig);
    } catch (err) {
      setStatus("error", err.message);
      log("error", `URL WSS inválida: ${err.message}`);
      return;
    }

    setStatus("connecting", `Conectando WSS (unidad #${activeConfig.vehicleId})...`);
    const safeDisplayUrl = url.replace(/([?&]token=)[^&]+/i, "$1***");
    log("info", `Abriendo canal WSS: ${safeDisplayUrl}`);

    try {
      socket = new WebSocket(url);
    } catch (err) {
      setStatus("error", err?.message || "No se pudo instanciar WebSocket");
      scheduleReconnect("WS_INIT_ERROR");
      return;
    }

    socket.addEventListener("open", () => {
      reconnectAttempt = 0;
      startHeartbeat();
      setStatus("connected", `Conectado (unidad #${activeConfig.vehicleId})`);
      log("success", `Canal WSS conectado para unidad #${activeConfig.vehicleId}.`);
    });

    socket.addEventListener("message", (event) => {
      const normalized = parseAndNormalizeWsMessage(event.data, activeConfig.vehicleId);
      if (!normalized) return;

      if (normalized.ignoredByVehicleFilter) {
        log("info", `Evento WSS ignorado (pertenece a vehículo #${normalized.vehicleId}).`);
        return;
      }

      if (typeof onMessageEvent === "function") {
        onMessageEvent(normalized);
      }
    });

    socket.addEventListener("error", () => {
      log("error", "Error en socket WSS.");
      if (status !== "connected") {
        setStatus("error", "Error de conexión WSS");
      }
    });

    socket.addEventListener("close", (event) => {
      socket = null;
      clearHeartbeatTimer();
      const code = event.code;
      const reason = event.reason || "";

      if (manualClose) {
        setStatus("disconnected", "Desconectado");
        return;
      }

      log("warn", `WSS cerrado inesperadamente (código ${code}${reason ? `: ${reason}` : ""}).`);
      setStatus("disconnected", `Cerrado (${code})`);

      if (typeof onUnexpectedClose === "function") {
        onUnexpectedClose({ code, reason });
      }

      if (code === 1008 || code === 4001 || code === 4003 || code === 4401 || code === 4403) {
        setStatus("error", `Rechazado por autenticación/permisos (${code})`);
        log("error", `Reconexión WSS cancelada por rechazo de sesión (${code}).`);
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
