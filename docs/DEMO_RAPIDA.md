# Demo ya — BarraLAN POS (runbook de 10 minutos)

Tarjeta de comandos para demostrar el sistema **hoy mismo**, sin VPS, sin dominio y sin internet.
Todo corre en la laptop: la laptop es el servidor, la base de datos y la pantalla de caja.

> Guion comercial (qué decir en cada paso): `docs/DEMO.md`.
> Quién hace qué entre mesero, caja y gerencia: `docs/FLUJO.md`.
> Detalles técnicos y pruebas en vivo: `docs/PRUEBA_EN_VIVO.md`.
> Cuando quieras salir a internet con dominio propio: `docs/PRODUCCION.md`.

## 0. Checklist de 2 minutos (antes de salir)

- [ ] Laptop cargada + cargador.
- [ ] Node instalado: `node -v` → **v24 o superior** (el proyecto usa `node:sqlite`; probado en v26).
- [ ] Dependencias instaladas una sola vez: `npm install`.
- [ ] Router portátil (o hotspot del celular) — no necesitas el Wi-Fi del bar.
- [ ] 2 celulares: uno de cliente y uno de mesero (+ el tuyo de respaldo).
- [ ] `npm test` en verde (última vez: 41 + 42 comprobaciones OK).

## 1. Verificar que todo está sano (30 s)

```powershell
npm test
```

Debe terminar con `✔ 41 comprobaciones OK` del servidor y `✔ 42 comprobaciones de seguridad OK`.
Si algo falla, **no salgas a la calle** todavía: mira la sección «Problemas típicos».

## 2. Levantar el servidor (1 min)

```powershell
npm run serve:demo
```

Esto compila el frontend y arranca el servidor con datos de ejemplo. Espera esta salida:

```
BarraLAN POS — servidor (MODO DEMO)
  Base de datos: C:\...\data\barralan.sqlite
  Local:  http://localhost:8080
  Red:    http://192.168.8.100:8080     <-- esta es la que usan los celulares (tu IP será otra)
```

**Anota la dirección de «Red».** Si no aparece ninguna, la laptop no está conectada a la red
portátil (conéctala primero y vuelve a arrancar).

## 3. Abrir el panel en la laptop

1. Abre `http://localhost:8080` en el navegador de la laptop.
2. Entra como **Administrador** (nombre + rol; no hay contraseña en modo piloto).
3. Comprueba arriba el punto verde de «Servidor conectado».

## 4. Firewall: comprobar, y solo si falta, permitir (una vez por equipo)

Hazlo **después** de arrancar el servidor del paso 2.

**4.1 — Comprueba si ya está permitido** (no necesitas administrador):

```powershell
Get-NetFirewallRule -DisplayName "BarraLAN*" | Select-Object DisplayName,Enabled,Direction,Action,Profile
Get-NetFirewallApplicationFilter | Where-Object { $_.Program -like "*node*" } | Get-NetFirewallRule |
  Select-Object DisplayName,Enabled,Direction,Action,Profile
Test-NetConnection 192.168.31.223 -Port 8080 -InformationLevel Quiet   # usa TU IP de «Red»
```

- `True` en `Test-NetConnection` → **ya está listo**, salta al paso 5.
- Si aparece una regla `Node.js JavaScript Runtime` en `Allow` e `Inbound`, también está listo: Windows
  te preguntó al primer arranque y dijiste «Permitir». Esa regla cubre todos los puertos de `node.exe`.
- Tu red puede estar en categoría `Public` (habitual si Windows no reconoce el router): las reglas por
  **programa** no distinguen perfiles mal, las reglas por **puerto** sí. Tenlo en cuenta abajo.

**4.2 — Si no existe ninguna regla**, primero prueba lo fácil: cierra el servidor, arráncalo otra vez
y cuando Windows muestre el aviso de Firewall de Windows Defender marca **Redes privadas** (y
**públicas** solo si el celular se conecta por hotspot) y pulsa **Permitir acceso**.

Si el aviso no aparece o lo cerraste en su momento, abre PowerShell **como administrador**
(`Win + X` → *Terminal (Administrador)*) y ejecuta:

```powershell
New-NetFirewallRule -DisplayName "BarraLAN 8080" -Direction Inbound -Protocol TCP -LocalPort 8080 -Action Allow
```

Sin `-Profile` vale para todos los perfiles (dominio, privada y pública). **No** le pongas
`-Profile Private` en una red que Windows marca como `Public`: no abriría nada.

Alternativa sin comandos: `Win + R` → `wf.msc` → *Reglas de entrada* → *Nueva regla* → **Puerto** →
TCP → `8080` → *Permitir la conexión* → marcar los tres perfiles → nombre `BarraLAN 8080`.

**4.3 — Deshacer al terminar la demo** (opcional, como administrador):

```powershell
Remove-NetFirewallRule -DisplayName "BarraLAN 8080"   # o: Set-NetFirewallRule ... -Enabled False
```

## 5. Preparar los QR de las mesas

1. En el panel: **Admin → QR de mesas**.
2. Verifica que la dirección sea la de «Red» (`http://192.168.x.x:8080`). Si la app detectó la IP
   sola, aparece un botón para aplicarla; si no, escríbela a mano y pulsa **Aplicar**.
3. Pulsa **Imprimir hoja** (o muestra los QR en pantalla para la demo).

## 6. Prueba de humo con un celular (1 min)

1. Conecta el celular a la misma red.
2. Escanea el QR de la mesa 01 → debe abrir `http://192.168.x.x:8080/m/01`.
3. En la laptop, **Mesero → abrir mesa 01**: aparece un PIN de 4 dígitos.
4. Dicta el PIN en el celular, agrega un producto y confirma la ronda.
5. En la laptop, **Salón → “Por servir”**: toca **Servido** y mira cómo el celular del
   cliente cambia a *Servido* sin recargar.
6. Toca la **tarjeta de la mesa**: se abre su cuenta con lo pedido, lo servido, lo pendiente y el
   total. Es lo que se le muestra a la mesa cuando pregunta “¿cómo voy?”.
7. La comanda aparece en **Caja** sin recargar. Si esto funciona, la demo está lista.
8. Pulsa el botón **🔔 Sonido** en Salón: es lo que hace que la campanita se oiga cuando
   una mesa llame (los navegadores exigen un toque previo).

## 7. Guion de la demo (8 minutos, delante del cliente)

| Min | Dónde | Qué haces | Qué debe ver el dueño |
| --- | --- | --- | --- |
| 0–1 | Panel | Ventas del día, mesas abiertas | Que ya hay un sistema con números, no un prototipo |
| 1 | Panel | *Tasa BCV del día* → `36,50` → **Guardar tasa** | El total de Caja cambia a bolívares en todas las pantallas a la vez |
| 1–2 | Mesero | Escribe su nombre, abre la mesa 02, dicta el PIN | El PIN nace y muere con la mesa; la mesa queda con *Mesero: Ana* |
| 2–4 | Celular del cliente | Escanea QR, escribe PIN, pide 2 cervezas y confirma | Su pedido aparece en la barra al instante |
| 4 | Salón | Toca la tarjeta de la mesa | La cuenta completa: pedido, servido, pendiente, total en USD **y en Bs.** |
| 4 | Salón | **Atender esta mesa** y el filtro **Mis mesas** | La mesa pasa a su nombre, Caja muestra *Atiende: Ana* y el otro mesero lo ve al instante |
| 4 | Salón | Toca **Servido** en “Por servir” | El celular del cliente cambia a *Servido* solo, sin recargar |
| 4–5 | Caja | Intenta cobrar de menos | **El servidor rechaza**: nadie puede tocar la cuenta |
| 5–6 | Caja | Cobra mixto (Pago Móvil **en Bs.** + Zelle) | La mesa se cierra, el PIN muere y el ticket dice a qué tasa se cobró |
| 6–7 | Celular otra vez | Recarga el enlace viejo | Ya no puede pedir: la sesión fue revocada |
| 7–8 | Panel | Reportes + auditoría | Quién abrió, quién cobró, a qué hora y a qué tasa |

Frases que cierran: *«los datos son del bar, no de la nube»*, *«si se va el internet, la caja
sigue cobrando»*, *«el enlace que le mandé al cliente por WhatsApp ya no sirve para tocar la
cuenta»*.

## 8. Cerrar la demo

1. Pulsa **Reiniciar demo** en el banner para dejar el sistema limpio.
2. `Ctrl+C` en la terminal para detener el servidor.
3. Si quieres guardar la cuenta de la demo: copia `data\barralan.sqlite` a un pendrive.

## 9. Problemas típicos

| Síntoma | Causa | Arreglo |
| --- | --- | --- |
| El celular no carga nada | Firewall o red distinta | Repite el paso 4 y verifica que estén en la misma Wi-Fi |
| `EADDRINUSE` | Otro proceso en el 8080 | `node server/index.mjs --port 8081 --demo --reset` y usa esa URL |
| «no aparece la dirección de Red» | Sin Wi-Fi / adaptador apagado | Conéctate al router y vuelve a arrancar |
| El QR abre `localhost` | Se imprimió desde la vista local | **Admin → QR de mesas → Aplicar** con la IP de red y reimprime |
| El celular se queda en «Conectando…» | Datos móviles activos | Apaga los datos: el celular debe usar solo el Wi-Fi de la demo |
| «El PIN no sirve» | Se cobró / se reinició la demo | El PIN se regenera al abrir la mesa: dicta el nuevo |
| Pantalla lenta con 4 celulares | Router doméstico saturado | Baja a 2-3 dispositivos o usa un router 5 GHz |

## 10. Después de la demo

- **Si el bar quiere probarlo mañana**: deja la laptop en el local con `npm run serve` (sin
  `--demo`), apunta el QR a la IP del local y agenda la instalación definitiva.
- **Si quieres que funcione por datos móviles** (cliente fuera del local, dueño mirando desde su
  casa): siguiente paso obligatorio, `docs/PRODUCCION.md` — VPS + dominio + Cloudflare.
- **Antes de quedar expuesto a internet** hay un pendiente real: el login de personal todavía no
  pide contraseña. Hasta que eso exista, la app debe quedarse en la red local o detrás de
  Cloudflare Access. Está detallado en `docs/PRODUCCION.md`, sección «Riesgos conocidos».
