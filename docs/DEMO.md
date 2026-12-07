# Demo en un bar — BarraLAN POS

Guion y montaje para demostrar el sistema en un local **sin depender de la red ni de la
configuración del bar**. Todo corre en tu propia red portátil: no instalas nada en sus equipos ni
pides credenciales.

## 1. Lo que llevas

| Elemento | Para qué |
| --- | --- |
| Laptop con Node 26 y el proyecto | Corre el servidor + base de datos + pantalla de caja |
| Router portátil (TP-Link TL-WR902AC, GL.iNet, o el hotspot de tu celular) | Tu propia Wi-Fi, sin internet |
| 3 o 4 QR de mesa impresos **con la IP de tu laptop** | Que el dueño escanee como cliente |
| Tu celular + un celular de respaldo | Un cliente y un mesero |
| Extensión / cargadores | Una demo con batería muerta no vende |

## 2. Montaje (10 minutos antes de entrar)

1. Conecta el router **sin internet** y crea la red `BarraLAN DEMO` (clave simple).
2. En la laptop:

   ```powershell
   npm run serve:demo
   ```

   Imprime las direcciones. Anota la de "Red", por ejemplo `http://192.168.8.100:8080`.
3. Abre esa dirección en la laptop y entra como **Administrador**.
4. Ve a **Mesero → QR de mesas**, pulsa **Usar la del servidor** y luego **Imprimir hoja**.
   Cada QR queda apuntando a tu laptop (`.../m/01`, `.../m/02`, ...).
5. Permite el puerto en el firewall (una sola vez):

   ```powershell
   New-NetFirewallRule -DisplayName "BarraLAN 8080" -Direction Inbound -Protocol TCP -LocalPort 8080 -Action Allow
   ```

6. Prueba con tu celular: escanéa un QR, escribe el PIN que dicta el mesero y confirma una ronda.
   Si eso funciona, la demo está lista.

> Regla de oro: la Wi-Fi es tuya, la IP es tu laptop, los datos están en tu laptop. El bar no tiene
> que darte nada.

## 3. Guion de 9 minutos

1. **Panel (1 min)** — ventas del día, mesas abiertas, ticket promedio.
2. **Tasa del día (30 s)** — en el panel, *Tasa BCV del día*: escribe `36,50`, **Guardar tasa**.
   Muestra que el total de Caja ya aparece en bolívares, en todas las pantallas a la vez.
   (Si no la cargas, Caja solo deja cobrar en divisas: ese también es un buen argumento.)
3. **Mesero (2 min)** — escribe su nombre, abre la mesa 01, dicta el PIN, muestra la comanda
   apareciendo en barra. La mesa queda a su nombre: en Caja se lee *Atiende: Ana* y con dos meseros
   cada uno filtra **Mis mesas** (nadie pregunta de quién es la mesa).
4. **Cliente (2 min)** — el dueño escanea el QR, escribe el PIN, pide dos cervezas y confirma.
   La misma ronda aparece en la pantalla del mesero y en caja.
5. **Servir (30 s)** — en Salón toca **Servido** en “Por servir”: el celular del cliente cambia
   a *Servido* solo. Es la prueba de que las dos pantallas son la misma cuenta.
6. **La cuenta (20 s)** — toca la **tarjeta de la mesa**: se abre con lo pedido, lo servido, lo que
   falta, el total en USD y su equivalente en Bs. a la tasa del día.
7. **Caja (1 min)** — cobra mixto: **Pago Móvil en Bs.** (teclea bolívares, la caja muestra el
   equivalente) + Zelle. La mesa se cierra, el PIN muere en el acto y el ticket muestra
   `Bs. … @ 36,5150`.
8. **Cliente otra vez (1 min)** — pide la cuenta / llama al mesero y la alerta salta en el panel
   (y en la tablet del mesero, con campanita: activa antes el botón **🔔 Sonido**).
9. **Reportes + cierre (1 min)** — ventas, productos más vendidos, auditoría de quién cobró qué
   y a qué tasa.
10. **Reiniciar demo** — usa el botón del banner superior y deja el sistema limpio para la próxima
    visita.

## 4. Preguntas que siempre hacen

- **¿Necesito internet?** No. Todo funciona en la red local; el QR es fijo y no depende de la nube.
- **¿Y si se va la luz?** El estado está en SQLite con WAL; al volver, la cuenta sigue como estaba.
- **¿Cuántos celulares aguanta?** Los que aguante tu router (20-40 típico en uno doméstico).
- **¿Los QR hay que reimprimirlos cada vez?** No: el QR solo lleva el número de mesa, el PIN y el
  token cambian solos en cada visita.
- **¿Se puede imprimir el ticket?** La hoja de QR sí; el ticket térmico ESC/POS está pendiente.

## 5. Planes B

- **Sin router**: usa el hotspot de tu celular. Antes, prueba que dos celulares se vean entre sí
  (algunos operadores aíslan clientes).
- **Sin laptop**: la app funciona 100% local en un solo dispositivo; muestra el flujo ahí.
- **Con la Wi-Fi del bar**: pídeles la IP que te asignan o conecta tu router como AP y usa tu propia
  red igual. Solo cambia la dirección en la hoja de QR.
- **Quieres que funcione por datos móviles** (o mostrarlo a alguien que no está en el local):

  ```powershell
  cloudflared tunnel --url http://localhost:8080
  ```

  Te da una URL `https` temporal: pégala en **QR de mesas**, reimprime y ya pueden entrar desde
  cualquier lado.

## 6. Checklist antes de salir de casa

- [ ] `npm run test:server` en verde
- [ ] `npm run serve:demo` arranca sin errores
- [ ] Router cargado + cable + extensión
- [ ] Firewall del puerto 8080 permitido
- [ ] QR impresos con la IP que entrega tu router
- [ ] Celular de respaldo con la URL abierta
- [ ] Batería de laptop y celulares al 100%

## 7. Después de la demo

- Cierra el servidor: no queda nada instalado en el bar.
- Si quieren piloto real, arranca sin datos de ejemplo (`npm run serve`): la base queda en
  `data/barralan.sqlite`.
- Respaldo: con la app cerrada, copia ese archivo (y los `-wal`/`-shm` si existen).

## 8. Limitaciones que conviene decir de frente

- La tasa BCV **la escribe gerencia a mano** (no hay cotización automática todavía); queda
  registrado quién la cargó y cuándo, y cada pago en Bs. guarda la tasa usada.
- El menú del cliente sigue en USD: la conversión a bolívares se ve en Caja, la cuenta y el ticket.
- División de cuenta "individual": hoy es solo etiqueta.
- La campanita suena en las pantallas del personal (Salón, Caja, Gerencia), no en el celular del
  cliente.
- Impresión térmica ESC/POS y factura fiscal SENIAT: no implementadas.
- El piloto corre con Node instalado en la PC del bar; el `.exe` de Tauri (sin Node) es el paso
  siguiente, con la misma API (ver `docs/PRUEBA_EN_VIVO.md`, sección 9).
- Usa una red propia y no la del bar: dentro de una misma red, un cliente con conocimientos podría
  leer el estado público (consumos, sin PIN).
