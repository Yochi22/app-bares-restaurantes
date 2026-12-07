CLAUDE.md — BarraLAN POS (Especificación Maestra de Arquitectura, HA, Escalabilidad, Ciberseguridad y UX/UI)

1. Visión del Producto y Principios Rectores

BarraLAN POS es una plataforma operativa y financiera híbrida (Local-First + Cloud Edge) diseñada para bares, tascas y restaurantes en Venezuela que demandan velocidad extrema en hora pico, operación multimoneda transparente (Bs., USD, Zelle, USDT) y continuidad ininterrumpida ante fallas eléctricas o de internet.

Pilares No Negociables

Ultraligero y Rápido: Aplicación de escritorio nativa con Tauri (< 20 MB de instalador, bajo consumo de RAM en PCs de caja modestas) y frontend web ligero (< 150 KB gzipped en móvil para cargar en < 300 ms sobre redes 3G/4G).

UX/UI Moderna, Humana e Intuitiva (Referencia Visual: Fina Partner): Interfaz limpia, cálida y libre de fricción visual. Superficies blancas sobre lienzo neutro (#f6f7f9), acento esmeralda fintech (#10b981), tipografía Plus Jakarta Sans + IBM Plex Mono (tabular-nums), cobro en 2–4 clics y manejo táctil de 1 toque para meseros.

Emisión Base Incluida + Add-on Fiscal Opcional: Por defecto opera con Nota de Consumo Interna (sin costo adicional ni dependencias externas). La Facturación Fiscal SENIAT (Imprenta Digital Prov. SNAT/2024/000102 o Impresora Fiscal Prov. 0071) se implementa como módulo opcional activable por comercio (fiscal_addon_enabled).

2. Arquitectura Híbrida y Escalable (Local-First + Cloud Edge)

┌──────────────────────────────────────────────────────────────────────────────┐
│ PLANO EDGE / NUBE (Cloudflare CDN + WAF + Control Plane Multi-Tenant)        │
│ • Assets estáticos del menú cacheados globalmente (cero carga al PC local)   │
│ • Cloudflare Tunnel (Zero-Trust Outbound) -> Enruta /m/:mesaId al bar        │
│ • Telemetría, respaldos cifrados R2/S3 y gestión centralizada de licencias   │
└──────────────────────────────────────┬───────────────────────────────────────┘
                                       │ Túnel TLS 1.3 Saliente (Sin puertos abiertos)
┌──────────────────────────────────────▼───────────────────────────────────────┐
│ PLANO LOCAL SOBERANO (App Escritorio Tauri en PC Caja · 192.168.1.10)        │
│ • Core Backend: Node.js (Fastify) / Rust + WebSockets (Socket.io / ws)       │
│ • Persistencia Primaria: SQLite en modo WAL + Cola de eventos idempotentes   │
│ • Motor Tributario: Strategy Pattern (InternalReceiptDriver | SeniatDrivers) │
└───────────────┬──────────────────────────────────────────────┬───────────────┘
                │ Wi-Fi Privado Staff (WPA3-PSK)               │ Red Invitados (AP Isolation)
┌───────────────▼───────────────┐                ┌─────────────▼───────────────┐
│ Móviles / Tablets Meseros     │                │ Clientes (Datos Móviles o   │
│ (PWA Local-First en LAN)      │                │ Wi-Fi Invitados del local)  │
└───────────────────────────────┘                └─────────────────────────────┘


Estructura Modular del Proyecto (Monorepo Limpio)

barralan-pos/
├── CLAUDE.md                     # Reglas maestras de arquitectura, seguridad y negocio
├── docs/
│   └── plataforma_bar_local.html # Prototipo interactivo de referencia UX/UI
├── src-tauri/                    # Contenedor nativo de escritorio (Windows/Linux) + puente USB/ESC-POS
├── server/                       # Servidor local embebido (Fastify + WebSockets + SQLite WAL)
│   ├── db/
│   │   ├── schema.sql            # Tablas, índices, triggers y bitácora hash encadenada
│   │   └── backup-worker.js      # Snapshots locales + replicación cifrada a nube
│   ├── modules/
│   │   ├── tables/               # Ciclo de vida de mesas, QR fijos y sesiones SES-XXXX
│   │   ├── orders/               # Carrito borrador vs. ítems confirmados inmutables
│   │   ├── payments/             # Conciliación multimoneda (Bs., USD, Zelle, USDT) y Corte Z
│   │   ├── billing/              # Strategy Pattern: Nota Consumo (Core) + SENIAT (Opcional)
│   │   └── audit/                # Registro inmutable append-only con SHA-256
│   └── security/                 # RBAC, HMAC session tokens, rate-limit y validación de precios
└── web/                          # Frontend responsivo (React + Vite + Bootstrap 5 / Fina UI)
    ├── views/
    │   ├── ClientCatalogView.jsx # Catálogo amigable, borrador, AlertDialog y subcuentas
    │   ├── WaiterTouchView.jsx   # Interfaz táctil de 1 toque, alertas enrutadas y relevos
    │   └── CashierPosView.jsx    # Cobro mixto, vista previa ticket 80mm y Cierre de Caja
    └── store/                    # Estado sincronizado vía WebSockets + cola offline IndexedDB


3. Alta Disponibilidad (HA) y Escalabilidad

3.1. Resiliencia ante Cortes Eléctricos e Internet (Un Solo Router)

Continuidad Eléctrica: PC de Caja conectada a UPS dedicado (autonomía ≥ 45 min para cubrir transición a planta eléctrica).

Operación Offline de Salón (100 % LAN): Si cae la fibra óptica del proveedor ISP, el router interno sigue enlazando Caja, Meseros e impresoras térmicas sin interrupción. Si se requiere mantener activos los pedidos desde datos móviles de clientes durante una caída larga, basta conectar un móvil por USB/hotspot al PC de Caja; Cloudflare Tunnel reconecta automáticamente en < 5 segundos sin cambiar URLs ni IP.

Cola Offline en Dispositivos de Meseros (PWA + IndexedDB): Cada acción genera un event_uuid único en el cliente; si un mesero pierde cobertura en una zona ciega del local, la comanda se almacena localmente y se sincroniza con idempotencia al recuperar señal (evitando pedidos duplicados).

3.2. Persistencia, Recuperación ante Desastres (RPO / RTO) y Escalabilidad

SQLite en Modo WAL (PRAGMA journal_mode = WAL; synchronous = NORMAL;): Garantiza lecturas concurrentes sin bloqueos mientras decenas de clientes, meseros y caja operan simultáneamente.

Estrategia de Respaldo Dual:

Snapshot local automático cada 15 minutos en unidad secundaria cifrada.

Replicación incremental asíncrona hacia almacenamiento S3/R2. Ante falla física total del PC de Caja, una laptop de respaldo restaura el turno completo (mesas abiertas, correlativos y arqueo) en < 3 minutos (RTO < 3 min).

Escalabilidad Multi-Sucursal: Cada sucursal opera de forma autónoma con su propio núcleo local (Edge Computing) y reporta métricas consolidadas en tiempo real a un panel central en la nube sin sobrecargar la red del local.

4. Ciberseguridad por Áreas (Defensa en Profundidad)

Área 1: Seguridad Perimetral y Segmentación de Red

Zero-Trust Ingress (Cloudflare Tunnel): Cero puertos abiertos (80/443) en el router del bar e IP pública oculta. Todo tráfico externo pasa por WAF, mitigación DDoS y Rate Limiting en el borde.

Aislamiento en Router Único:

SSID Staff (WPA3-PSK): Exclusivo para PC de Caja, impresoras LAN y teléfonos de meseros.

SSID Invitados (AP / Client Isolation ON): Bloquea comunicación lateral entre dispositivos clientes y prohíbe acceso directo a la IP interna de Caja (192.168.1.10); solo permite resolver la URL pública del menú.

Área 2: Seguridad de Sesiones, QR Fijos y Anti-Manipulación

QR Físico Permanente Desacoplado: La calcomanía de la mesa (tuapp.ve/m/04) solo contiene el identificador estático de estación (mesa_id). Al activar la mesa, el backend genera un token criptográfico efímero (SES-XXXX + firma HMAC-SHA256 en cookie HttpOnly; SameSite=Strict).

Invalidación Inmediata al Cobrar: Al cerrar la cuenta en Caja, el session_token se revoca en memoria y SQLite, devolviendo 401 Session Expired a cualquier enlace guardado previamente.

Zero-Trust en Precios y Cantidades: El frontend nunca envía precios al servidor; el backend calcula subtotales, conversiones a tasa BCV y totales directamente desde el catálogo en SQLite. Los ítems confirmados quedan marcados como inmutables (locked = 1) para el rol Cliente.

Anti-Spam: Límite de 10 peticiones/minuto por sesión y enfriamiento obligatorio (cooldown = 10s) en el botón Llamar mesero.

Área 3: Control de Acceso (RBAC) y Auditoría Inmutable

Separación Estricta de Roles (PIN rápido / Sesión):

Cliente: Solo gestiona borrador de su mesa activa y envía rondas confirmadas.

Mesero: Activa mesas, enruta alertas propias, transfiere mesas y anula ítems pendientes con motivo obligatorio.

Cajero / Encargado: Única autoridad para cobrar, emitir comprobantes, ajustar tasa BCV y ejecutar el Cierre de Caja (Corte Z).

Bitácora Encadenada por Hash (audit_logs): Toda anulación de ítem confirmado, cambio de tasa BCV o cierre de turno almacena entry_hash = SHA256(prev_hash + timestamp + actor_id + payload), detectando cualquier alteración manual en la base de datos.

Área 4: Cifrado y Cumplimiento Documental

Cifrado Extremo a Extremo: TLS 1.3 en tránsito y AES-256-GCM para respaldos en nube y credenciales sensibles (llaves API de Imprenta Digital cuando el add-on esté activo).

Correlativos Atómicos: Transacciones serializadas en SQLite para garantizar numeración estrictamente secuencial sin saltos ni colisiones.

5. Flujo Funcional y Reglas de Negocio (UX/UI Fina-Style)

Activación por Mesero: Mesas cerradas por defecto $\rightarrow$ Mesero recibe al cliente, toca Activar Mesa, elige modalidad (Grupal o Individual) y queda asignado como responsable único de sus llamados (con escalamiento a Caja si no atiende en 120s).

Catálogo Cliente con Confirmación: Búsqueda instantánea, filtros por categoría, subcuentas múltiples y división de cuenta. El cliente arma su Carrito Borrador y confirma mediante AlertDialog con advertencia de inmutabilidad.

Cobro Multimoneda y Cierre de Caja: Soporte nativo para pagos combinados (Pago Móvil, Punto de Venta, Efectivo Bs., Efectivo Divisas, Zelle, USDT) con referencia obligatoria por canal, emisión de Nota de Consumo Interna (incluida) o Factura Fiscal SENIAT (módulo opcional BillingService con Exentos, IVA 16 % e IGTF 3 % proporcional) y arqueo cuadrado al centavo en el Corte Z.