# BarraLAN POS

POS local-first para bares, tascas y restaurantes en Venezuela.

Aplicación de escritorio nativa y ultraligera (**Tauri + Rust + SQLite WAL**) que actúa
como servidor central local del comercio, sirviendo en tiempo real (WebSockets) las
vistas de **Meseros** y **Clientes** (accesibles vía datos móviles mediante Cloudflare
Tunnel o Wi-Fi local).

## Pilares

- **Local-first + Cloud Edge** — opera 100 % local; la nube solo gestiona licencias,
  actualizaciones y respaldo opcional.
- **Alta disponibilidad** — SQLite WAL, eventos idempotentes (UUID), tolerancia a
  cortes eléctricos o de internet.
- **Seguridad por capas** — QR fijos desacoplados de tokens efímeros `SES-XXXX`
  (HMAC), RBAC y bitácora encadenada por hash.
- **Cobro multimoneda** — Bs./USD/Zelle/USDT, Nota de Consumo + add-on fiscal SENIAT. La tasa
  BCV del día la fija gerencia, viaja a todas las cajas y **queda guardada en cada pago**.
- **Mesero de la mesa** — la mesa abierta sabe quién la atiende: cada mesero filtra *Mis mesas*,
  caja ve *Atiende: …* y al cobrar se libera sola (todo en la auditoría).

## Estructura

- `src-tauri/` — contenedor nativo + servidor embebido (axum + rusqlite + tokio-tungstenite)
- `server/` — servidor de sincronización del piloto (Node + `node:sqlite` + SSE), sirve `web/dist`
- `web/` — frontend React + Vite + shadcn/ui (Caja, Mesero, Cliente, Manager)
- `docs/` — referencia de diseño UX/UI, guía de prueba en vivo y guion de demo

## Desarrollo

```bash
npm install          # instala dependencias del workspace web
npm run web:dev      # Vite (frontend)
npm run tauri:dev    # app de escritorio (requiere toolchain Rust)
```

## Piloto y demos (sin compilar Rust)

```bash
npm run serve        # compila el frontend y levanta el servidor en http://0.0.0.0:8080
npm run serve:demo   # igual, con datos de ejemplo y botón "Reiniciar demo"
npm run serve:prod   # modo endurecido (CSP, HSTS, CORS cerrado, sin demo) para el VPS
npm run test         # humo del servidor (41) + seguridad (42)
npm run test:server  # solo la prueba de humo
npm run test:security # solo el test de seguridad en modo --prod
npm run seed:gen     # regenera server/seed.json desde web/src/lib/mock-data.ts
```

Caja, meseros y celulares comparten la misma cuenta en tiempo real por REST + SSE. Cada mesa recibe
un token efímero que el servidor valida y revoca al cobrar; la vista pública nunca incluye tokens ni
PIN. El mesero marca lo que ya sirvió desde **Salón → “Por servir”** (el cliente lo ve al instante),
toca la tarjeta de la mesa para ver su cuenta completa —pedido, servido, pendiente y total— y
las mesas que llaman suenan en las pantallas de personal. Quién hace qué, en `docs/FLUJO.md`. El guion
completo para demostrar el sistema en un bar está en `docs/DEMO.md`; la tarjeta de
comandos para la demo de hoy, en `docs/DEMO_RAPIDA.md`; los detalles técnicos, en
`docs/PRUEBA_EN_VIVO.md` (sección 10); y el despliegue con dominio, VPS, Cloudflare y pruebas de
seguridad, en `docs/PRODUCCION.md`.

## Configuración

Ver `.env.example`. Los secretos (clave HMAC de sesiones/auditoría, claves AES,
API keys SENIAT) se anclan al keyring del SO y **no** se guardan en archivo.
