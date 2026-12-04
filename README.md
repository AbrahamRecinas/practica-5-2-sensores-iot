# Sensor Lab · Electrónica Sensorial para IoT (`practica-5-2-sensores-iot`)

Aplicación web móvil independiente, modular, responsiva y accesible para el control sensorial inercial (`DeviceOrientationEvent` / `DeviceMotionEvent`) de la **Grúa RC IoT de 12 funciones físicas** (`MOD-GRUA-12F`, Unidad `#1`), construida con **HTML5, CSS3, Bootstrap 5.3.3 y JavaScript ES6+ nativo** (sin frameworks ni build, lista para GitHub Pages con rutas relativas).

> **Ejecución segura y sin hardware acoplado:** Todas las lecturas inerciales se procesan localmente en el navegador. El sistema nunca transmite lecturas crudas de sensores al backend y arranca siempre en estado `DESARMADO` y modo `LOCAL`.

---

## 1. Arquitectura y principios de diseño (SOLID)

```text
Sensores Inerciales (deviceorientation / devicemotion)  ──o──▶ Simulador local (solo escritorio)
   └─▶ js/sensor-manager.js (permisos iOS/Android, performance.now, stale watchdog, pasa-bajos gravedad)
          ├─▶ js/orientation-engine.js (FUNCIÓN PURA: Δβ, Δγ, Δα circular [-180°,180°], zona muerta, histéresis)
          └─▶ js/shake-engine.js       (FUNCIÓN PURA: proyección Z mundo + detección 2 fases + cooldown)
                 └─▶ js/command-controller.js (FSM determinista: DESARMADO/LOCAL/ARMADO/ENVIANDO/ERROR)
                        └─▶ js/app.js (createControlCommandAdapter)
                               ├─▶ js/api-client.js (REST POST /api/vehiculos/{id}/movimiento)
                               └─▶ js/ws-client.js  (WSS /ws/vehiculo/{id}?token=..., correlación HTTP↔WSS)
```

- **SRP y OCP:** Los motores (`orientation-engine.js`, `shake-engine.js`) son funciones puras sin DOM ni red; el controlador (`command-controller.js`) no depende del DOM y recibe adaptadores inyectados.
- **Renderizado seguro:** `js/ui.js` usa **exclusivamente `textContent`**, `createElement` y Canvas 2D (cero `innerHTML`).
- **Distinción física real:** Un evento recibido por WSS confirma la difusión desde el backend AWS, **no** confirma ejecución física en el ESP8266; el watchdog de seguridad y la temporización física corresponden al microcontrolador.

---

## 2. Estructura de archivos

```text
practica-5-2-sensores-iot/
├── index.html                           # Interfaz móvil-first Bootstrap 5.3.3 + favicon SVG
├── css/
│   └── styles.css                       # Estilos responsivos, botón hombre muerto, consola
├── js/
│   ├── config.js                        # URLs AWS, umbrales ajustables iniciales, catálogo referencia
│   ├── sensor-manager.js                # Gestión deviceorientation/devicemotion, permisos iOS, pasa-bajos
│   ├── orientation-engine.js            # Motor puro de inclinación y rotación circular [-180°, 180°]
│   ├── shake-engine.js                  # Motor puro de sacudida vertical Z mundo en 2 fases
│   ├── command-controller.js            # Máquina de estados determinista y seguridad hombre muerto
│   ├── api-client.js                    # Cliente REST Fetch + AbortController + validación JSON
│   ├── ws-client.js                     # Cliente WSS operador + heartbeat PING + correlación HTTP↔WSS
│   ├── ui.js                            # Renderizado seguro (solo textContent) + Canvas 2D en vivo
│   └── app.js                           # Orquestador + createControlCommandAdapter + simulador escritorio
├── tests/
│   ├── orientation-engine.test.mjs      # Pruebas unitarias motor de orientación (node --test)
│   ├── shake-engine.test.mjs            # Pruebas unitarias motor de sacudida (node --test)
│   └── command-controller.test.mjs      # Pruebas unitarias FSM y seguridad (node --test)
├── .nojekyll                            # Desactiva procesamiento Jekyll en GitHub Pages
├── .gitignore
└── README.md
```

---

## 3. Dependencias fijadas

| Dependencia | Versión fijada | Origen |
| :--- | :---: | :--- |
| **Bootstrap CSS & JS Bundle** | `5.3.3` | `https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/css/...` / `.../js/...` |
| **JavaScript** | ES6+ nativo | Sin transpilador ni bundler |
| **Pruebas unitarias** | Node.js `node --test` | Probado con Node `v24.19.0` |

---

## 4. Compatibilidad Android / iOS

- **Contexto seguro obligatorio:** `DeviceOrientationEvent` y `DeviceMotionEvent` exigen origen `HTTPS` (`window.isSecureContext === true`). En GitHub Pages (`https://abrahamrecinas.github.io/practica-5-2-sensores-iot/`) opera nativamente sobre TLS.
- **iOS (Safari 13+):** `sensor-manager.js` invoca `DeviceOrientationEvent.requestPermission()` y `DeviceMotionEvent.requestPermission()` de inmediato dentro del evento de toque (`click`) del botón **Activar sensores** sin `await` previo que rompa el gesto de usuario. Además, corrige inversión de signo en `accelerationIncludingGravity` respecto a la convención W3C cuando `event.acceleration` entrega `null`.
- **Android (Chrome / Firefox / Edge):** Registra los listeners directamente sin requerir `requestPermission()`. Si el dispositivo no expone `acceleration` lineal sin gravedad, aplica filtro pasa-bajos adaptativo por `dt` sobre `accelerationIncludingGravity` y valida `|g| ∈ [7.0, 12.5] m/s²` tras calentamiento; si la gravedad no es fiable, deshabilita automáticamente la detección de sacudidas.
- **Escritorio:** Al no detectar muestras físicas tras `1200 ms`, el laboratorio habilita el panel **Simulador local (solo escritorio)** claramente etiquetado como *Simulación local*.

---

## 5. Tabla de correspondencia (`MOD-GRUA-12F`) y umbrales iniciales

Verificada contra `GET /api/public/modelos` y `GET /api/vehiculos/1/comandos` de `https://grua-abraham.duckdns.org`.

| Señal / Gesto | Umbral / Condición inicial | Cód. físico | Comando real (`MOD-GRUA-12F`) |
| :--- | :--- | :---: | :--- |
| **Inclinación adelante (`β`)** | `Δβ <= -10°` (histéresis `3°`, estable `250 ms`) | **`1`** | **Avanzar** |
| **Inclinación atrás (`β`)** | `Δβ >= +10°` (histéresis `3°`, estable `250 ms`) | **`2`** | **Retroceder** |
| **Inclinación derecha (`γ`)** | `Δγ >= +10°` (histéresis `3°`, estable `250 ms`) | **`7`** | **Diagonal derecha** *(giro/avance orugas derecha)* |
| **Inclinación izquierda (`γ`)** | `Δγ <= -10°` (histéresis `3°`, estable `250 ms`) | **`8`** | **Diagonal izquierda** *(giro/avance orugas izquierda)* |
| **Rotación horaria (`α`)** | `Δα <= -15°` circular `[-180°, 180°]` (`250 ms`) | **`3`** | **Girar derecha** *(plataforma/cabina; ángulo físico no 1:1)* |
| **Rotación antihoraria (`α`)** | `Δα >= +15°` circular `[-180°, 180°]` (`250 ms`) | **`4`** | **Girar izquierda** *(plataforma/cabina; ángulo físico no 1:1)* |
| **Sacudida vertical arriba** | Impulso `>= +5 m/s²` + frenado opuesto en `100–300 ms` | **`5`** | **Alzar pala** *(pulso `500 ms` → `12 · DETENER`, cooldown `800 ms`)* |
| **Sacudida vertical abajo** | Impulso `<= -5 m/s²` + frenado opuesto en `100–300 ms` | **`6`** | **Bajar pala** *(pulso `500 ms` → `12 · DETENER`, cooldown `800 ms`)* |
| **Neutral / conflicto / fallo** | Dentro de zona muerta, 2 ejes en conflicto o desarme | **`12`** | **Detener** *(prioridad absoluta)* |
| **Botones táctiles restantes** | Generados desde catálogo activo y rol | **`9, 10, 11, 13, 14`** | **Luces, Sonido, Demo fábrica, Encender, Apagar** |

---

## 6. Pruebas de contrato REST y WSS en Postman

1. **Verificar salud AWS + RDS:**
   - `GET https://grua-abraham.duckdns.org/api/health`
   - Respuesta esperada `200 OK`: `{"status":"ok","api":"online","rds":{"status":"online","latency_ms":...}}`.
2. **Autenticarse (obtener `access_token`):**
   - `POST https://grua-abraham.duckdns.org/api/auth/login`
   - Body JSON: `{"correo": "<tu_correo>", "password": "<tu_password>"}`
3. **Consultar catálogo real de unidad `#1`:**
   - `GET https://grua-abraham.duckdns.org/api/vehiculos/1/comandos`
   - Header: `Authorization: Bearer <access_token>`
   - Toma el `id_comando` correspondiente a cada `codigo_fisico` (`1..14`).
4. **Abrir pestaña WebSocket en Postman:**
   - URL: `wss://grua-abraham.duckdns.org/ws/vehiculo/1?token=<access_token>`
   - Al conectar recibirás `{"evento":"ESTADO_INICIAL","id_vehiculo":1,...}`.
   - Envía `{"evento":"PING"}` cada `25 s` si deseas mantener viva la sesión; responderá `{"evento":"PONG",...}`.
5. **Enviar movimiento por REST y validar evento WSS:**
   - `POST https://grua-abraham.duckdns.org/api/vehiculos/1/movimiento`
   - Body JSON: `{"id_comando": <id_comando_real>, "es_emergencia": false}`
   - En la pestaña WSS observarás `{"tipo":"MOVIMIENTO_INDIVIDUAL","evento":"MOVIMIENTO_INDIVIDUAL","id_vehiculo":1,"codigo_fisico":5,...}` seguido por el evento de `codigo_fisico: 12` al disparar el paro.

---

## 7. Publicación en GitHub Pages (`main` / `root`)

1. Asegúrate de subir la carpeta `practica-5-2-sensores-iot` como raíz del repositorio homónimo en GitHub (`https://github.com/abrahamrecinas/practica-5-2-sensores-iot`).
2. Verifica que `.nojekyll` esté en la raíz y que todas las importaciones en `index.html` y `js/` usen rutas relativas (`./css/styles.css`, `./js/app.js`).
3. En **Settings → Pages**:
   - **Source:** `Deploy from a branch`
   - **Branch:** `main` · **Folder:** `/ (root)`
4. URL pública resultante: `https://abrahamrecinas.github.io/practica-5-2-sensores-iot/`

---

## 8. Checklist de seguridad

- [x] Sin secretos, contraseñas, tokens JWT ni claves AWS/RDS en el código fuente.
- [x] Arranque garantizado en estado `DESARMADO` y modo `LOCAL`.
- [x] Habilitación mantenida (hombre muerto `pointerdown`/`pointerup`/`pointercancel`) y postura neutral obligatoria antes de armar.
- [x] Prioridad absoluta de `12 · DETENER` (botón destacado, foco visible, atajos `Espacio`/`Escape`).
- [x] Desarme inmediato, incremento de `epoch` (invalida respuestas HTTP tardías) e intento de `12 · DETENER` solo con canal disponible ante: soltar hombre muerto, muestra atrasada (`> 600 ms`), `visibilitychange` (`hidden`), cambio de modo, error HTTP o cierre WSS.
- [x] Sin retransmisión/cola automática tras reconectar y sin envío de lecturas crudas de sensores al servidor.
- [x] Renderizado seguro en `js/ui.js` usando únicamente `textContent` (cero `innerHTML`).

---

## 9. Guía de integración futura en `CONTROL` (4.1)

Para integrar **Joystick (4.1) + Visión por Computadora (5.1) + Sensores Inerciales (5.2)** dentro de `CONTROL` sin duplicar contratos REST/WSS:

1. **Inyectar el adaptador común:** Reutiliza `createControlCommandAdapter` (`js/app.js`) pasando la instancia compartida del cliente API de `CONTROL` (`POST /api/vehiculos/{id}/movimiento`) y el `id_vehiculo` activo.
2. **Selector exclusivo de fuente de entrada:** Mantén un único estado `activeInputSource ∈ { "JOYSTICK", "VISION_5_1", "SENSORES_5_2" }` en el árbitro de `CONTROL`:
   - Solo la fuente seleccionada puede invocar al adaptador remoto.
   - Las fuentes inactivas pueden permanecer en modo `LOCAL` para vista previa o pausadas (`detener()`).
3. **Paro obligatorio al conmutar fuente:** Al cambiar entre `JOYSTICK`, `VISION_5_1` y `SENSORES_5_2`:
   - Desarmar inmediatamente las demás fuentes (`controller.detener({ emergency: false })` / liberar hombre muerto).
   - Emitir **`12 · DETENER`** (`es_emergencia: false`) a través del adaptador antes de activar la nueva fuente, garantizando que ningún movimiento continuo quede enganchado al cambiar de interfaz.

---

Desarrollado por Abraham Falcon Recinas · Práctica 5.2 Electrónica Sensorial IoT · 2026
