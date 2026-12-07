# Prueba en vivo — BarraLAN POS

Guía paso a paso para probar el sistema en celulares, instalar el `.exe`, revisar la
base de datos y exponer el menú por internet.

## 0. Estado actual (leer primero)

Lo que ya funciona:

- Todo el frontend compila y corre (`tsc --noEmit` sin errores y `vite build` OK).
- **Servidor de sincronización** (`server/index.mjs`, Node + SQLite nativo): sirve la app compilada,
  guarda el estado real y sincroniza caja, meseros y celulares por REST + SSE. Ver sección 10.
- La vista de cliente tiene control de sesión por mesa: cada mesa recibe un token efímero al
  activarse y se revoca al cobrar. Un enlace viejo no puede modificar la cuenta actual.
- El QR de cada mesa es fijo (solo lleva el identificador de la estación, por ejemplo `/m/04`) y se
  imprime desde la app. La sesión se protege con un PIN de 4 dígitos que el mesero dicta; el PIN y
  el token se regeneran al activar y se revocan al cobrar.
- El PIN se valida en el servidor y NO viaja a los celulares de los clientes: la vista pública del
  estado lo omite y solo la recibe el personal con sesión abierta.
- Sin servidor, la app sigue funcionando 100% local (estado en `localStorage`,
  `barralan-pos-v1`). Útil para demos en un solo equipo.

Lo que todavía falta:

- Backend Rust/Tauri: `src-tauri/src/server/api/` y `src-tauri/src/server/ws/` siguen vacíos. El
  piloto usa el servidor Node; el `.exe` con servidor embebido es el paso siguiente (misma API, ver
  sección 9).
- División de cuenta real ("individual"): sigue siendo solo etiqueta.
- Impresión térmica ESC/POS y envío de factura por WhatsApp: no implementados.

Diferencia clave respecto a versiones anteriores: **ya hay sincronización real entre dispositivos**
cuando la app se abre desde el servidor (`npm run serve` o `npm run serve:demo`). El `localStorage`
queda como caché y como modo de respaldo cuando no hay servidor.

## 1. Requisitos

Ya tienes:

- Node.js v26 y npm 11.

Falta instalar (para el `.exe`):

1. Rust (toolchain MSVC) y Visual Studio Build Tools con C++.
2. Tauri CLI (está en `package.json`; solo hay que instalar dependencias de la raíz).
3. WebView2 (en Windows 10/11 suele venir preinstalado).

Instalación sugerida (PowerShell):

```powershell
winget install --id Rustlang.Rustup -e
winget install --id Microsoft.VisualStudio.2022.BuildTools -e
```

Después de instalar Visual Studio Build Tools, abre "Visual Studio Installer", entra a
"Modificar" y marca la carga de trabajo "Desarrollo para el escritorio con C++" (MSVC v143 +
Windows SDK). Reinicia la terminal y verifica:

```powershell
rustc --version
cargo --version
```

Si Rust no toma el toolchain correcto:

```powershell
rustup default stable-msvc
```

## 2. Instalar dependencias del proyecto

Desde la raíz `proyecto bares`:

```powershell
npm install
```

Esto instala el workspace `web` y el CLI de Tauri de la raíz.

## 3. Probar la interfaz desde celulares por Wi-Fi (sin `.exe`)

Es la forma más rápida de ver el rediseño en un teléfono.

1. Levanta el servidor de desarrollo:

   ```powershell
   npm run web:dev
   ```

   Ya está configurado `host: true` en `web/vite.config.ts`, así que escucha en toda la red local
   en el puerto 5173.

2. En la PC, averigua la IP local:

   ```powershell
   ipconfig
   ```

   Busca la IPv4 del adaptador de Wi-Fi, por ejemplo `192.168.1.50`.

3. Permite el puerto en el firewall (PowerShell como Administrador, una sola vez):

   ```powershell
   New-NetFirewallRule -DisplayName "BarraLAN 5173" -Direction Inbound -Protocol TCP -LocalPort 5173 -Action Allow
   ```

4. En el celular, conéctate a la MISMA red Wi-Fi (apaga los datos móviles) y abre:

   ```
   http://192.168.1.50:5173
   ```

5. Entra como Administrador para ver el panel nuevo, o como Mesero para ver las mesas.

## 4. Probar el flujo de cliente y la seguridad

Hazlo primero en un solo dispositivo y en el mismo navegador; después repítelo con el servidor
levantado (`npm run serve:demo`) y varios celulares a la vez.

Sigue estos pasos para crear mesas nuevas, imprimir su QR fijo y probar la sesión con PIN.

### 4.1 QR fijo y PIN de mesa

1. Abre el login y entra como Administrador.
2. Ve a "Mesas" (módulo Mesas). Verás el botón "QR", el botón "Nueva mesa" y, en cada mesa
   cerrada, un botón para eliminarla.
3. Pulsa "QR": se abre la hoja de QRs. Ajusta "Dirección pública del menú" a la dirección que
   abrirá el celular, por ejemplo `http://192.168.1.50:5173`, y pulsa "Aplicar".
4. Pulsa "Imprimir hoja". Cada mesa sale con su QR y su dirección, por ejemplo
   `http://192.168.1.50:5173/m/04`.
5. Entra como Mesero y activa la Mesa 03 (modalidad Grupal). La mesa queda abierta y muestra un
   PIN de 4 dígitos en su tarjeta.
6. Escanea el QR de esa mesa con el celular (o abre `http://IP:5173/m/m-03`). La página pide el
   PIN; escribe el que muestra la tarjeta del mesero y pulsa "Entrar a la mesa".
7. Ya dentro, añade productos, ajusta cantidades y confirma la ronda. El dispositivo recuerda la
   sesión mientras la mesa siga abierta.
8. El ícono de refrescar junto al PIN genera un PIN nuevo sin tocar el QR ni sacar a quien ya
   entró.

El QR no cambia nunca: solo apunta al identificador fijo de la mesa (`/m/04`). Lo que cambia es la
sesión (PIN y token). Por eso la calcomanía se imprime una vez y se reutiliza.

### 4.2 Seguridad de la sesión

1. El botón "Compartir menú" sigue disponible: copia `/m/m-03?k=TOKEN`, que entra sin pedir PIN.
   Sirve para mesas que atiende directamente el mesero.
2. Cobra la mesa en Caja. El token y el PIN se revocan y la mesa queda cerrada.
3. Vuelve a abrir el enlace anterior: la cuenta ya no se puede modificar.
4. Reactiva la mesa: se generan token y PIN nuevos. El enlace anterior y el PIN anterior dejan de
   servir; solo el PIN vigente (o el enlace nuevo) permite pedir.
5. Abre `/m/m-03` sin `?k=` con la mesa abierta: muestra el menú en solo lectura y el formulario
   del PIN.

Nota importante: si mandas ese enlace a OTRO celular, ese otro dispositivo tiene su propio
`localStorage` (con las mesas cerradas), por lo que verá "Mesa cerrada". Eso es exactamente lo que
resuelve la sección 9 (estado compartido real vía backend).

### 4.3 Servir el pedido y avisos con sonido

Con `npm run serve:demo` y dos dispositivos (Salón en la laptop, cliente en el celular):

1. El cliente confirma una ronda. En **Salón** aparece la sección **“Por servir”** con la mesa y
   sus ítems.
2. Toca **Servido** en un ítem: el celular del cliente cambia a *Servido* sin recargar y el ítem
   queda como etiqueta `2× Mojito ↺` en la tarjeta de la mesa.
3. Toca la etiqueta `↺`: el cliente lo vuelve a ver *En preparación* (sirve para corregir un toque
   equivocado). **Servir todo** marca de una vez todos los pendientes de esa mesa.
4. Toca la **tarjeta de la mesa** (no el botón de servir): se abre la **cuenta completa** con el
   resumen (pedidos / servidos / por servir), el total, los ítems por ronda y el estado de cada
   uno. Debe coincidir con lo que ve el cliente en su celular. Ahí mismo puedes marcar **Servido**,
   **↺ Devolver**, **Servir todo**, copiar el enlace del menú o generar un **PIN nuevo**.
5. Desde el celular pulsa **Llamar mesero**. El aviso aparece en Salón, en Caja y en Gerencia con el
   mismo texto en español (nunca `call_waiter`).
6. Sonido: pulsa **🔔 Sonido** arriba en Salón (o en la barra lateral de Caja/Gerencia). Debe sonar
   una nota de prueba. Pide otra vez desde el celular: suena la campanita. Silencia y repite: no
   suena. La preferencia queda guardada en ese dispositivo.
7. **Atender** deja el aviso en azul (“Atendiendo”); **Listo** lo borra. Al cobrar la mesa, sus
   avisos desaparecen solos. Después del cobro, volver a tocar esa mesa muestra la **última cuenta
   cobrada** con sus métodos de pago.

### 4.4 Tasa BCV del día y cobro en bolívares

1. Entra como **Gerente** (`/admin`). En la tarjeta **Tasa BCV del día** escribe `36,50` y pulsa
   **Guardar tasa**. Debe aparecer *Bs. 36,50 por USD* con tu nombre y “hace unos segundos”, más el
   chip `Bs. 36,50/USD` en la barra superior.
2. Abre `/caja` en otra pestaña: el aviso verde **Tasa del día** aparece al instante (llega por el
   mismo push del servidor, sin recargar).
3. En una línea de pago elige **Pago Móvil (Bs.)**: el campo pide *Monto en Bs.* y debajo muestra el
   equivalente en dólares. Elige **Zelle**: pide dólares. **Cubrir resto** rellena la línea con lo
   que falta, en la moneda del método.
4. Cobra una cuenta mixta (Pago Móvil en Bs. + Zelle). El ticket muestra `TOTAL Bs. …` y la tasa
   usada; al tocar la mesa cobrada en Salón, el pago en Bs. aparece como `Bs. … @ 36,50`.
5. **Guardas**: desde la consola del navegador intenta un `rate.set` con sesión de caja o de mesero
   → el servidor responde *«solo gerencia o administración puede cambiar la tasa del día»*. En un
   servidor recién reiniciado (`--reset`), la caja no deja cobrar en Bs. y avisa *«No hay tasa del
   día: la caja solo acepta divisas»*.
6. **Tasa vieja**: si la tasa cargada es de otro día, Caja y la barra superior lo marcan en ámbar
   (*«es la tasa del …»*). Se cobra con ese número a la vista, nunca con uno inventado.
7. Reinicia el servidor: la tasa sigue ahí (vive en SQLite con el resto del estado).

### 4.5 El mesero de la mesa

1. En `/` escribe tu nombre (p. ej. **Ana**) y entra como **Mesero**. El nombre se recuerda en ese
   dispositivo y es el que firma la auditoría.
2. Abre una mesa con **Activar mesa**. La tarjeta queda con *Mesero: Ana* y en la barra superior la
   tarjeta de la mesa indica quién la atiende: abrir la mesa ya la pone a tu nombre.
3. Entra como **Mesero** en otro celular con el nombre **Luis**: en la tarjeta de esa mesa toca
   **Atender esta mesa**. En el primer celular la mesa cambia a *Mesero: Luis* sin recargar (llega
   por el push) y la auditoría de `/admin` guarda `mesa.asignar (Mesa 01 → Luis)`.
4. En `/caja`, las pestañas de mesas abiertas muestran `Mesa 01 · Luis` y el encabezado de la cuenta
   dice *Atiende: Luis*: caja sabe a quién preguntar por esa cuenta.
5. **Mis mesas**: en `/mesero`, el conmutador **Todas / Mis mesas (n)** deja solo las mesas a tu
   nombre. Con una mesa abierta por otra persona, **Asignarme** (dentro de *Ver cuenta*) la pasa a
   tu nombre sin salir de la pantalla.
6. **Liberar**: en *Ver cuenta*, **Liberar mesa** quita el mesero (`mesa.liberar` en la auditoría) y
   la mesa vuelve a *Sin mesero asignado* — el relevo de turno queda registrado.
7. Cobra la mesa: al cerrarse la cuenta el mesero se limpia solo, para que la próxima visita se
   asigne a quien la atienda. Lo mismo comprueba `npm run test:server` (asignar, pasar a otro,
   liberar y limpieza al cobrar) y `npm run test:security` (sin sesión de personal no se asigna, el
   nombre se recorta a 40 caracteres).


Con Rust y las Build Tools instaladas:

1. Compila y empaqueta:

   ```powershell
   npm run tauri:build
   ```

2. Los instaladores quedan en:

   ```
   src-tauri/target/release/bundle/nsis/BarraLAN POS_0.1.0_x64-setup.exe
   src-tauri/target/release/bundle/msi/BarraLAN POS_0.1.0_x64_en-US.msi
   ```

3. Ejecuta el `setup.exe` y abre "BarraLAN POS".

Notas de empaquetado (importante antes de llevarlo a un bar real):

- El `.exe` abre la ventana de escritorio correctamente.
- El servidor embebido (axum) se levanta en `0.0.0.0:8080`, pero sirve `./web/dist` y usa
  `./data/barralan.sqlite` con rutas RELATIVAS al directorio de ejecución. En la app instalada esas
  rutas no quedan junto al ejecutable todavía (los `resources` del bundle están vacíos). Para que
  el `.exe` sirva el menú a los celulares hay que empaquetar `web/dist` como recurso y resolver la
  ruta (pendiente).
- Mientras tanto, para probar por LAN usa el servidor de desarrollo de la sección 3.

Variables de entorno que reconoce el servidor (opcionales):

```powershell
$env:BARRA_HOST = "0.0.0.0"
$env:BARRA_PORT = "8080"
$env:BARRA_DB_PATH = "C:\BarraLAN\data\barralan.sqlite"
```

## 6. Base de datos

- Archivo por defecto: `./data/barralan.sqlite` (relativo a donde se ejecute).
- Al arrancar se crea el archivo y se activan `journal_mode=WAL`, `synchronous=NORMAL`,
  `foreign_keys=ON` y `busy_timeout=5000` (ver `src-tauri/src/db/pool.rs`).
- El esquema completo está en `src-tauri/db/schema.sql` (unos 21 KB con tablas, índices y la
  bitácora encadenada por hash), pero AÚN no se ejecuta automáticamente: falta el migrador.
- Para inspeccionar o preparar pruebas, abre el archivo con "DB Browser for SQLite" o aplica el
  esquema a mano sobre una copia:

  ```powershell
  sqlite3 .\data\barralan.sqlite ".read src-tauri/db/schema.sql"
  ```

- En WAL verás también `barralan.sqlite-wal` y `barralan.sqlite-shm` junto al archivo principal.

El runner de migraciones es una de las tareas de la sección 9; hasta que exista, el frontend no lee
ni escribe en esta base.

## 7. Exponer el menú por internet (datos móviles)

Útil para que un celular fuera del Wi-Fi del local (o con datos móviles) abra el menú. Usa un túnel
TEMPORAL solo para pruebas.

Opción A: Cloudflare Tunnel rápido

```powershell
winget install --id Cloudflare.cloudflared -e
cloudflared tunnel --url http://localhost:5173   # apunta al Vite de pruebas (sección 3)
```

Cloudflare te devuelve una URL `https://...trycloudflare.com`. Ábrela en el celular. Al ser
`https`, el portapapeles del navegador ya funciona y el enlace de mesa se copia sin problemas.

Si más adelante quieres exponer el servidor embebido del `.exe`, apunta el túnel al puerto 8080:

```powershell
cloudflared tunnel --url http://localhost:8080
```

Opción B: ngrok

```powershell
ngrok http 5173
```

Advertencias de seguridad al exponer a internet:

- Un túnel público deja el menú accesible desde cualquier lugar. Úsalo solo durante la prueba y
  ciérralo al terminar.
- El control real (auth por rol, validación de precios en servidor, token HMAC de sesión y
  rate-limit) vive en el backend, que todavía no está conectado. No expongas esto en producción
  hasta completar la sección 9.
- Igual que en LAN, cada dispositivo tiene su propio estado local hasta conectar el backend.

## 8. Checklist de verificación

- `http://IP:8080/health` responde `ok` (cuando corras el servidor Rust).
- La app abre en el celular por Wi-Fi.
- Se ve el rediseño (panel de Inicio, sidebar, vista de cliente nueva).
- Como Mesero: activar mesa; el detalle de la mesa (tocar la tarjeta) copia el enlace con token.
- Mesa abierta: muestra el PIN de 4 dígitos y el botón para regenerarlo.
- Tocar una mesa abre su cuenta: pedido, servido, por servir, total y —si ya se cobró— los pagos.
- Hoja de QRs: un QR por mesa con la dirección pública configurada, listo para imprimir.
- QR fijo: pide PIN y, con el PIN vigente, permite añadir y confirmar.
- Con el enlace actual (mismo dispositivo): permite añadir, ajustar y confirmar la ronda.
- Enlace viejo o sin token: solo lectura, no permite modificar la cuenta.
- Sin emojis y sin flechas de texto en botones ni enlaces.

Comando de verificación de tipos y compilación:

```powershell
npm run check      # tsc (web) + cargo check (Rust, requiere toolchain)
```

## 9. Próximos pasos para el backend nativo (Tauri)

El piloto ya cubre la sincronización con el servidor Node (sección 10). Para llevarla al `.exe`
sin depender de que Node esté instalado, falta portar la MISMA API a Rust:

1. Handlers REST equivalentes a `server/index.mjs`: `/api/health`, `/api/state`, `/api/join`,
   `/api/staff/login`, `/api/cmd` y el push en vivo (`/api/events`).
2. WebSocket o SSE por sala, con dos vistas: pública (sin PIN) y de personal (con PIN y mesa).
3. Migrador de `src-tauri/db/schema.sql` y repositorios rusqlite por módulo. El piloto guarda el
   estado como documento JSON versionado en SQLite, decisión suficiente para el volumen de un bar.
4. Empaquetar `web/dist` como recurso del `.exe`, resolver `static_dir` y mover la base de datos al
   directorio de datos de la app.
5. Recién entonces: prueba con varios celulares (mesero, cliente) y la caja contra el mismo `.exe`.

La seguridad de la sección 4.2 ya se aplica en el servidor Node: tokens de mesa, PIN con límite de
intentos, precios y cobros validados del lado servidor, y comandos de personal con sesión.

## 10. Servidor de sincronización (piloto con Node + SQLite)

### 10.1 Arranque

```powershell
npm run seed:gen     # solo si cambian el catálogo o las mesas de web/src/lib/mock-data.ts
npm run serve        # compila la app y levanta el servidor en http://0.0.0.0:8080 (datos reales)
npm run serve:demo   # datos de ejemplo: mesas abiertas, ventas, llamados pendientes
```

Al arrancar imprime las direcciones disponibles:

```
BarraLAN POS — servidor (MODO DEMO)
  Base de datos: C:\...\proyecto bares\data\barralan.sqlite
  Local:  http://localhost:8080
  Red:    http://192.168.1.50:8080
```

Abre la dirección "Red" en los celulares (misma Wi-Fi, datos móviles apagados) y úsala también en
Ajustes → QR de mesas: el botón "Usar la del servidor" la rellena sola.

### 10.2 Permiso de firewall (una sola vez, PowerShell como Administrador)

```powershell
New-NetFirewallRule -DisplayName "BarraLAN 8080" -Direction Inbound -Protocol TCP -LocalPort 8080 -Action Allow
```

### 10.3 Qué hace el servidor

- Sirve la app compilada (`web/dist`) y resuelve rutas como `/m/04` o `/admin/qrs`.
- Guarda todo en `data/barralan.sqlite` (WAL): estado versionado + bitácora de comandos.
- API: `GET /api/health`, `GET /api/state`, `POST /api/join`, `POST /api/staff/login`,
  `POST /api/cmd`, `POST /api/demo/reset` y `GET /api/events` (SSE).
- Push en vivo por SSE: un pedido confirmado aparece en caja y en el celular sin recargar.
- Validaciones del lado servidor: precio tomado del catálogo, cantidades 1-99, PIN con máximo de
  intentos por minuto, cobro que cubra el total y comandos de personal con sesión.
- Vista pública del estado sin PIN: el celular del cliente nunca recibe el PIN de las mesas.
- Cada mesa recibe un token efímero que se valida en el servidor y se revoca al cobrar; el
  servidor solo entrega a cada dispositivo los datos de su propia mesa.
- `--demo`: datos de ejemplo y botón "Reiniciar demo" en el banner superior de la app.
- `--prod`: modo endurecido para internet (CSP, HSTS, CORS cerrado, límites por IP, sin demo).
  Ver `docs/PRODUCCION.md`.
- Otras banderas: `--port 8080`, `--db ruta.sqlite`, `--reset` (borra el estado guardado),
  `--origin https://dominio`, `--trust-proxy` y `--staff-ttl ms` (caducidad de sesiones de
  personal, 12 h por defecto).

### 10.4 Pruebas automáticas

```powershell
npm run test:server    # humo funcional (41 comprobaciones)
npm run test:security  # seguridad en modo --prod (42 comprobaciones)
```

Levanta el servidor real y verifica 41 comprobaciones: PIN correcto e incorrecto, token falso,
precios puestos por el servidor, **marcar un ítem como servido (y deshacerlo)**, cobro insuficiente,
revocación al cobrar, SSE entre dispositivos, rotación de PIN sin expulsar a los clientes ya unidos,
alta de mesas y edición de catálogo, la tasa del día con cobro en bolívares, **el mesero asignado a
cada mesa (asignar, pasar a otro, liberar y limpieza al cobrar)** y persistencia tras reiniciar.

El test de seguridad arranca además una instancia con `--prod` y comprueba cabeceras (CSP, HSTS,
CORS), que la vista pública no filtre tokens ni PIN, que un token inválido o caducado devuelva 401,
que `demo.reset` no exista, que el path traversal y los métodos peligrosos se rechacen, y que la
fuerza bruta de PIN y de altas de personal se corte con 429.

### 10.5 Modo local (sin servidor)

Si abres `npm run web:dev` sin el servidor, la app funciona como antes: estado en `localStorage`.
El banner de sincronización solo aparece cuando hay servidor conectado.


