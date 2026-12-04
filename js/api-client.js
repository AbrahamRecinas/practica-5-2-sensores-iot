/**
 * Cliente REST centralizado para la API FastAPI de la Grúa RC IoT.
 * Usa Fetch async/await + AbortController (timeout), validación JSON, manejo de X-Error-Code
 * y escritura estricta por POST según OpenAPI 3.1.0 (nunca GET para mutaciones).
 */

export class ApiError extends Error {
  constructor(message, { status = 0, code = null, detail = null, body = null } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.detail = detail;
    this.body = body;
  }
}

/**
 * Extrae el JWT de la respuesta real de POST /api/auth/login (esquema TokenResponse),
 * validando los nombres de campo reales (access_token, ws_token, token) sin asumir secretos.
 */
export function extractTokenFromAuthResponse(data) {
  if (!data || typeof data !== "object") {
    return { token: null, tokenField: null, refreshToken: null };
  }
  const candidates = ["access_token", "ws_token", "token"];
  let token = null;
  let tokenField = null;
  for (const field of candidates) {
    if (typeof data[field] === "string" && data[field].trim().length > 0) {
      token = data[field].trim();
      tokenField = field;
      break;
    }
  }
  const refreshToken =
    typeof data.refresh_token === "string" && data.refresh_token.trim().length > 0
      ? data.refresh_token.trim()
      : null;

  return { token, tokenField, refreshToken };
}

export function createApiClient({ baseUrl, timeoutMs = 10000, onAuthExpired = null }) {
  let accessToken = null;
  let refreshToken = null;

  function setTokens({ access = null, refresh = null } = {}) {
    accessToken = access;
    refreshToken = refresh;
  }

  function clearTokens() {
    accessToken = null;
    refreshToken = null;
  }

  function getAccessToken() {
    return accessToken;
  }

  async function request(path, { method = "GET", body = null, auth = false, timeout = timeoutMs } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);

    const headers = {
      Accept: "application/json",
    };

    if (body !== null && body !== undefined) {
      headers["Content-Type"] = "application/json";
    }

    if (auth) {
      if (!accessToken) {
        clearTimeout(timer);
        throw new ApiError("Sesión no iniciada (falta Bearer token).", {
          status: 401,
          code: "NO_AUTH_TOKEN",
        });
      }
      headers.Authorization = `Bearer ${accessToken}`;
    }

    let response;
    try {
      response = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        body: body !== null && body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      if (err?.name === "AbortError") {
        throw new ApiError(`Timeout HTTP (${timeout} ms) en ${method} ${path}`, {
          status: 0,
          code: "NETWORK_TIMEOUT",
        });
      }
      throw new ApiError(`Error de red en ${method} ${path}: ${err?.message || "Sin conexión"}`, {
        status: 0,
        code: "NETWORK_ERROR",
      });
    } finally {
      clearTimeout(timer);
    }

    const headerErrorCode = response.headers.get("X-Error-Code");
    const contentType = response.headers.get("content-type") || "";
    let parsed = null;

    if (contentType.includes("application/json")) {
      try {
        parsed = await response.json();
      } catch {
        throw new ApiError("Respuesta JSON inválida del servidor.", {
          status: response.status,
          code: headerErrorCode || "INVALID_JSON",
        });
      }
    } else {
      const text = await response.text();
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = { raw: text };
        }
      }
    }

    if (!response.ok) {
      const errCode = headerErrorCode || parsed?.code || parsed?.error_code || null;
      const detailText =
        typeof parsed?.detail === "string"
          ? parsed.detail
          : Array.isArray(parsed?.detail)
          ? parsed.detail.map((d) => d?.msg || JSON.stringify(d)).join("; ")
          : parsed?.message || response.statusText || `HTTP ${response.status}`;

      if (response.status === 401 && auth && typeof onAuthExpired === "function") {
        onAuthExpired(errCode || "HTTP_401");
      }

      throw new ApiError(detailText, {
        status: response.status,
        code: errCode,
        detail: parsed?.detail ?? null,
        body: parsed,
      });
    }

    return parsed;
  }

  async function checkHealth() {
    const data = await request("/api/health", { method: "GET", auth: false });
    if (!data || typeof data !== "object") {
      throw new ApiError("Respuesta inválida de /api/health", { code: "INVALID_HEALTH_PAYLOAD" });
    }
    return data;
  }

  async function getPublicModelos() {
    const data = await request("/api/public/modelos", { method: "GET", auth: false });
    if (!Array.isArray(data)) {
      throw new ApiError("Formato inesperado en /api/public/modelos", { code: "INVALID_CATALOG" });
    }
    return data;
  }

  async function getPublicExhibicion() {
    const data = await request("/api/public/exhibicion", { method: "GET", auth: false });
    if (!Array.isArray(data)) {
      throw new ApiError("Formato inesperado en /api/public/exhibicion", { code: "INVALID_EXHIBICION" });
    }
    return data;
  }

  async function login(correo, password) {
    if (typeof correo !== "string" || correo.trim().length < 3 || typeof password !== "string" || password.length < 1) {
      throw new ApiError("Ingresa correo y contraseña válidos.", { status: 400, code: "VALIDATION_ERROR" });
    }
    const data = await request("/api/auth/login", {
      method: "POST",
      auth: false,
      body: { correo: correo.trim(), password },
    });
    const extracted = extractTokenFromAuthResponse(data);
    if (!extracted.token || !data?.usuario) {
      throw new ApiError("TokenResponse incompleto del servidor.", { code: "INVALID_TOKEN_RESPONSE" });
    }
    setTokens({ access: extracted.token, refresh: extracted.refreshToken });
    return { ...data, tokenField: extracted.tokenField };
  }

  async function refresh() {
    if (!refreshToken) {
      throw new ApiError("No hay refresh_token disponible.", { status: 401, code: "NO_REFRESH_TOKEN" });
    }
    const data = await request("/api/auth/refresh", {
      method: "POST",
      auth: false,
      body: { refresh_token: refreshToken },
    });
    if (data?.access_token) {
      setTokens({ access: data.access_token, refresh: data.refresh_token ?? refreshToken });
    }
    return data;
  }

  async function logout() {
    try {
      if (accessToken) {
        await request("/api/auth/logout", {
          method: "POST",
          auth: true,
          body: refreshToken ? { refresh_token: refreshToken } : null,
        });
      }
    } finally {
      clearTokens();
    }
  }

  async function getMe() {
    return request("/api/auth/me", { method: "GET", auth: true });
  }

  async function createGuestSession(vehicleId, duracionLimiteSeg = 300, identificadorInvitado = null) {
    const vid = Number(vehicleId);
    if (!Number.isInteger(vid) || vid < 1) {
      throw new ApiError("ID de vehículo inválido.", { status: 400, code: "INVALID_VEHICLE_ID" });
    }
    return request("/api/invitados/sesiones", {
      method: "POST",
      auth: true,
      body: {
        id_vehiculo: vid,
        duracion_limite_seg: Math.min(Math.max(Number(duracionLimiteSeg) || 300, 30), 3600),
        identificador_invitado: identificadorInvitado ? String(identificadorInvitado).slice(0, 64) : null,
      },
    });
  }

  async function getCurrentGuestSession() {
    return request("/api/invitados/sesiones/actual", { method: "GET", auth: true });
  }

  async function closeGuestSession() {
    return request("/api/invitados/sesiones/cerrar", { method: "POST", auth: true });
  }

  async function getVehicles() {
    const data = await request("/api/vehiculos/", { method: "GET", auth: true });
    const list = Array.isArray(data)
      ? data
      : Array.isArray(data?.vehiculos)
      ? data.vehiculos
      : Array.isArray(data?.items)
      ? data.items
      : Array.isArray(data?.data)
      ? data.data
      : null;

    if (!list) {
      throw new ApiError("Formato inesperado en listado de vehículos.", { code: "INVALID_VEHICLE_LIST" });
    }
    return list;
  }

  async function getVehicleCommands(vehicleId) {
    const vid = Number(vehicleId);
    if (!Number.isInteger(vid) || vid < 1) {
      throw new ApiError("ID de vehículo inválido.", { status: 400, code: "INVALID_VEHICLE_ID" });
    }
    const data = await request(`/api/vehiculos/${vid}/comandos`, { method: "GET", auth: true });
    const list = Array.isArray(data)
      ? data
      : Array.isArray(data?.comandos)
      ? data.comandos
      : Array.isArray(data?.items)
      ? data.items
      : Array.isArray(data?.data)
      ? data.data
      : null;

    if (!list) {
      throw new ApiError("Formato inesperado en catálogo de comandos.", { code: "INVALID_COMMAND_LIST" });
    }
    return list;
  }

  async function getVehicleState(vehicleId) {
    const vid = Number(vehicleId);
    if (!Number.isInteger(vid) || vid < 1) {
      throw new ApiError("ID de vehículo inválido.", { status: 400, code: "INVALID_VEHICLE_ID" });
    }
    return request(`/api/vehiculos/${vid}/estado`, { method: "GET", auth: true });
  }

  /**
   * Envío estricto por POST /api/vehiculos/{id_vehiculo}/movimiento (MovimientoRequest).
   */
  async function sendMovement(vehicleId, idComando, esEmergencia = false) {
    const vid = Number(vehicleId);
    const cmdId = Number(idComando);
    if (!Number.isInteger(vid) || vid < 1) {
      throw new ApiError("ID de vehículo inválido para movimiento.", { status: 400, code: "INVALID_VEHICLE_ID" });
    }
    if (!Number.isInteger(cmdId) || cmdId < 1) {
      throw new ApiError("id_comando lógico inválido (requiere entero >= 1).", {
        status: 400,
        code: "INVALID_COMMAND_ID",
      });
    }

    return request(`/api/vehiculos/${vid}/movimiento`, {
      method: "POST",
      auth: true,
      body: {
        id_comando: cmdId,
        es_emergencia: Boolean(esEmergencia),
      },
    });
  }

  return {
    setTokens,
    clearTokens,
    getAccessToken,
    checkHealth,
    getPublicModelos,
    getPublicExhibicion,
    login,
    refresh,
    logout,
    getMe,
    createGuestSession,
    getCurrentGuestSession,
    closeGuestSession,
    getVehicles,
    getVehicleCommands,
    getVehicleState,
    sendMovement,
  };
}
