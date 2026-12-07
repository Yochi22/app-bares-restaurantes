-- ============================================================================
-- BarraLAN POS — Schema v1 (0001_init.sql)
-- Convenciones:
--   * IDs        : UUIDv7 como TEXT (generados por la app, sortables)
--   * Dinero     : INTEGER en centavos (minor units). NUNCA FLOAT.
--   * Tasas      : INTEGER en puntos base (bps). IVA 16% = 1600, IGTF 3% = 300.
--   * Timestamps : INTEGER = epoch en milisegundos UTC (los setea la app).
--                  Se renderizan en America/Caracas (UTC-4, sin DST).
-- ============================================================================

-- PRAGMAs de bootstrap. journal_mode=WAL es persistente (se guarda en el archivo).
-- Los demás deben re-aplicarse por conexión en db/pool.rs.
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
PRAGMA wal_autocheckpoint = 1000;
PRAGMA temp_store = MEMORY;

CREATE TABLE _migrations (
  version    INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  applied_at INTEGER NOT NULL
);

-- ---------------------------------------------------------------------------
-- Identidad, multi-sucursal, licencias y RBAC
-- ---------------------------------------------------------------------------
-- Cliente propietario (empresa que compra N sucursales)
CREATE TABLE customers (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  contact_name  TEXT,
  contact_email TEXT,
  contact_phone TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE venues (
  id            TEXT PRIMARY KEY,
  customer_id   TEXT REFERENCES customers(id),
  name          TEXT NOT NULL,
  slug          TEXT UNIQUE,
  base_currency TEXT NOT NULL DEFAULT 'USD' REFERENCES currencies(code),
  timezone      TEXT NOT NULL DEFAULT 'America/Caracas',
  address       TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

-- Marca blanca por venue (nombre, logo, colores del cliente)
CREATE TABLE venue_branding (
  venue_id      TEXT PRIMARY KEY REFERENCES venues(id),
  display_name  TEXT NOT NULL,
  logo_asset    TEXT,
  primary_color TEXT NOT NULL DEFAULT '#10b981',
  accent_color  TEXT NOT NULL DEFAULT '#0ea5e9',
  dark_mode     INTEGER NOT NULL DEFAULT 0,
  updated_at    INTEGER NOT NULL
);

-- Licencia por sucursal (firmada Ed25519)
CREATE TABLE licenses (
  id             TEXT PRIMARY KEY,
  license_key    TEXT NOT NULL UNIQUE,
  customer_id    TEXT NOT NULL REFERENCES customers(id),
  venue_id       TEXT REFERENCES venues(id),
  sucursal_slot  INTEGER NOT NULL DEFAULT 1,
  sucursal_total INTEGER NOT NULL DEFAULT 1,
  features       TEXT NOT NULL DEFAULT '[]',   -- JSON: ["seniat", ...]
  plan           TEXT NOT NULL DEFAULT 'perpetua',
  activated_at   INTEGER,
  expires_at     INTEGER,                      -- NULL = perpetua
  last_check_at  INTEGER,
  grace_until    INTEGER,                      -- gracia offline
  created_at     INTEGER NOT NULL
);

-- Huella de máquina (licencia por equipo)
CREATE TABLE installations (
  id                  TEXT PRIMARY KEY,
  machine_fingerprint TEXT NOT NULL UNIQUE,
  os_name             TEXT,
  created_at          INTEGER NOT NULL
);

CREATE TABLE users (
  id               TEXT PRIMARY KEY,
  venue_id         TEXT NOT NULL REFERENCES venues(id),
  username         TEXT NOT NULL UNIQUE,
  display_name     TEXT NOT NULL,
  pin_hash         TEXT,          -- Argon2id del PIN rápido
  passphrase_hash  TEXT,          -- Argon2id de contraseña larga (opcional)
  role             TEXT NOT NULL CHECK (role IN ('admin','manager','cashier','waiter')),
  is_active        INTEGER NOT NULL DEFAULT 1,
  last_login_at    INTEGER,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL,
  deleted_at       INTEGER        -- soft delete
);

-- Sesiones staff + cliente (SES-XXXX). Se persiste SOLO el hash del token.
CREATE TABLE sessions (
  id             TEXT PRIMARY KEY,
  kind           TEXT NOT NULL CHECK (kind IN ('staff','client')),
  token_hash     TEXT NOT NULL UNIQUE,   -- SHA-256(token real)
  token_prefix   TEXT NOT NULL,          -- 'SES-XXXX' o 'STF-XXXX'
  user_id        TEXT REFERENCES users(id),
  table_id       TEXT REFERENCES tables(id),
  expires_at     INTEGER NOT NULL,
  created_at     INTEGER NOT NULL,
  revoked_at     INTEGER,                -- invalidación instantánea al cobrar
  revoked_by     TEXT REFERENCES users(id),
  revoked_reason TEXT,
  ip             TEXT,
  user_agent     TEXT
);

-- ---------------------------------------------------------------------------
-- Catálogo
-- ---------------------------------------------------------------------------
CREATE TABLE categories (
  id         TEXT PRIMARY KEY,
  venue_id   TEXT NOT NULL REFERENCES venues(id),
  name       TEXT NOT NULL,
  slug       TEXT,
  position   INTEGER NOT NULL DEFAULT 0,
  is_active  INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE products (
  id              TEXT PRIMARY KEY,
  venue_id        TEXT NOT NULL REFERENCES venues(id),
  category_id     TEXT REFERENCES categories(id),
  sku             TEXT,
  name            TEXT NOT NULL,
  description     TEXT,
  image_url       TEXT,          -- asset cacheado en CDN
  price_minor     INTEGER NOT NULL,       -- centavos en price_currency
  price_currency  TEXT NOT NULL DEFAULT 'USD' REFERENCES currencies(code),
  exento          INTEGER NOT NULL DEFAULT 0,    -- 1 = exento de IVA
  iva_bps         INTEGER NOT NULL DEFAULT 1600, -- 16.00%
  igtf_bps        INTEGER NOT NULL DEFAULT 0,    -- 3.00% si aplica
  allow_modifiers INTEGER NOT NULL DEFAULT 0,
  is_available    INTEGER NOT NULL DEFAULT 1,
  is_active       INTEGER NOT NULL DEFAULT 1,
  position        INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  deleted_at      INTEGER
);
CREATE TABLE modifier_groups (
  id             TEXT PRIMARY KEY,
  product_id     TEXT NOT NULL REFERENCES products(id),
  name           TEXT NOT NULL,
  required       INTEGER NOT NULL DEFAULT 0,
  min_selections INTEGER NOT NULL DEFAULT 0,
  max_selections INTEGER NOT NULL DEFAULT 1,
  position       INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE modifier_options (
  id                TEXT PRIMARY KEY,
  group_id          TEXT NOT NULL REFERENCES modifier_groups(id),
  name              TEXT NOT NULL,
  price_delta_minor INTEGER NOT NULL DEFAULT 0,
  is_active         INTEGER NOT NULL DEFAULT 1,
  position          INTEGER NOT NULL DEFAULT 0
);

-- ---------------------------------------------------------------------------
-- Mesas, órdenes e ítems (borrador vs confirmados inmutables)
-- ---------------------------------------------------------------------------
CREATE TABLE tables (
  id            TEXT PRIMARY KEY,
  venue_id      TEXT NOT NULL REFERENCES venues(id),
  station_id    TEXT NOT NULL,    -- slug estático del QR: /m/04 -> "04"
  label         TEXT NOT NULL,    -- "Mesa 04"
  zone          TEXT,
  seat_capacity INTEGER NOT NULL DEFAULT 4,
  is_active     INTEGER NOT NULL DEFAULT 1,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  UNIQUE (venue_id, station_id)
);

CREATE TABLE table_orders (
  id               TEXT PRIMARY KEY,
  venue_id         TEXT NOT NULL REFERENCES venues(id),
  table_id         TEXT NOT NULL REFERENCES tables(id),
  mode             TEXT NOT NULL CHECK (mode IN ('grupal','individual')),
  status           TEXT NOT NULL CHECK (status IN ('open','closed','cancelled')),
  guests_count     INTEGER NOT NULL DEFAULT 1,
  opened_by        TEXT REFERENCES users(id),
  closed_by        TEXT REFERENCES users(id),
  note             TEXT,
  subtotal_minor   INTEGER NOT NULL DEFAULT 0,
  iva_total_minor  INTEGER NOT NULL DEFAULT 0,
  igtf_total_minor INTEGER NOT NULL DEFAULT 0,
  tip_minor        INTEGER NOT NULL DEFAULT 0,
  total_minor      INTEGER NOT NULL DEFAULT 0,
  total_currency   TEXT NOT NULL DEFAULT 'USD' REFERENCES currencies(code),
  opened_at        INTEGER NOT NULL,
  closed_at        INTEGER
);

CREATE TABLE order_items (
  id                  TEXT PRIMARY KEY,
  order_id            TEXT NOT NULL REFERENCES table_orders(id),
  product_id          TEXT NOT NULL REFERENCES products(id),
  product_snapshot    TEXT NOT NULL,     -- JSON: nombre, precio y tasas al momento
  quantity            INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_minor    INTEGER NOT NULL,
  exento              INTEGER NOT NULL DEFAULT 0,
  iva_bps             INTEGER NOT NULL DEFAULT 1600,
  igtf_bps            INTEGER NOT NULL DEFAULT 0,
  status              TEXT NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending','preparing','served','voided')),
  locked              INTEGER NOT NULL DEFAULT 1,   -- inmutable para rol Cliente
  round_seq           INTEGER NOT NULL DEFAULT 1,   -- número de ronda
  created_by_user     TEXT REFERENCES users(id),     -- mesero
  created_by_session  TEXT REFERENCES sessions(id),  -- cliente
  void_reason         TEXT,
  voided_by           TEXT REFERENCES users(id),
  voided_at           INTEGER,
  event_uuid          TEXT NOT NULL UNIQUE,          -- idempotencia
  created_at          INTEGER NOT NULL
);
CREATE TABLE order_item_modifiers (
  id                TEXT PRIMARY KEY,
  order_item_id     TEXT NOT NULL REFERENCES order_items(id),
  option_id         TEXT REFERENCES modifier_options(id),
  name_snapshot     TEXT NOT NULL,
  price_delta_minor INTEGER NOT NULL DEFAULT 0
);

-- Carrito borrador del cliente (mutable; se convierte en order_items al confirmar)
CREATE TABLE draft_cart_items (
  id         TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  table_id   TEXT NOT NULL REFERENCES tables(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  quantity   INTEGER NOT NULL CHECK (quantity > 0),
  modifiers  TEXT,                   -- JSON [{option_id,name,price_delta_minor}]
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Llamados (mesero / pedir cuenta / ayuda) con escalamiento a 120s
CREATE TABLE call_requests (
  id                 TEXT PRIMARY KEY,
  venue_id           TEXT NOT NULL REFERENCES venues(id),
  table_id           TEXT NOT NULL REFERENCES tables(id),
  session_id         TEXT REFERENCES sessions(id),
  type               TEXT NOT NULL CHECK (type IN ('call_waiter','bill_request','help')),
  status             TEXT NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending','acknowledged','escalated','resolved')),
  assigned_waiter_id TEXT REFERENCES users(id),
  created_at         INTEGER NOT NULL,
  acknowledged_at    INTEGER,
  escalated_at       INTEGER,
  resolved_at        INTEGER,
  event_uuid         TEXT NOT NULL UNIQUE
);

-- ---------------------------------------------------------------------------
-- Moneda, tasas, pagos y comprobantes
-- ---------------------------------------------------------------------------
CREATE TABLE currencies (
  code          TEXT PRIMARY KEY,    -- 'VES' | 'USD' | 'USDT'
  name          TEXT NOT NULL,
  symbol        TEXT NOT NULL,
  minor_units   INTEGER NOT NULL DEFAULT 2,
  is_base       INTEGER NOT NULL DEFAULT 0,
  display_order INTEGER NOT NULL DEFAULT 0,
  is_active     INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE exchange_rates (
  id            TEXT PRIMARY KEY,
  venue_id      TEXT NOT NULL REFERENCES venues(id),
  currency_from TEXT NOT NULL REFERENCES currencies(code),
  currency_to   TEXT NOT NULL REFERENCES currencies(code),
  rate_micros   INTEGER NOT NULL,    -- rate * 1_000_000 (6 decimales)
  source        TEXT NOT NULL CHECK (source IN ('bcv','manual','provider')),
  valid_from    INTEGER NOT NULL,
  valid_to      INTEGER,
  created_by    TEXT REFERENCES users(id),
  created_at    INTEGER NOT NULL
);

CREATE TABLE payments (
  id              TEXT PRIMARY KEY,
  venue_id        TEXT NOT NULL REFERENCES venues(id),
  order_id        TEXT NOT NULL REFERENCES table_orders(id),
  method          TEXT NOT NULL CHECK (method IN
                    ('pago_movil','punto_venta','efectivo_bs',
                     'efectivo_divisas','zelle','usdt','transferencia')),
  amount_minor    INTEGER NOT NULL,
  currency_code   TEXT NOT NULL REFERENCES currencies(code),
  reference       TEXT NOT NULL,     -- referencia obligatoria por canal
  tip_minor       INTEGER NOT NULL DEFAULT 0,
  received_minor  INTEGER NOT NULL DEFAULT 0,
  change_minor    INTEGER NOT NULL DEFAULT 0,
  status          TEXT NOT NULL DEFAULT 'completed'
                  CHECK (status IN ('pending','completed','voided')),
  created_by      TEXT REFERENCES users(id),
  voided_at       INTEGER,
  event_uuid      TEXT NOT NULL UNIQUE,
  created_at      INTEGER NOT NULL
);
-- Correlativos atómicos: se incrementan en BEGIN IMMEDIATE (sin saltos)
CREATE TABLE sequences (
  venue_id      TEXT NOT NULL REFERENCES venues(id),
  name          TEXT NOT NULL,       -- 'nota_consumo' | 'factura_fiscal' | 'z_report' | 'order_no'
  current_value INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (venue_id, name)
);

CREATE TABLE receipts (
  id                    TEXT PRIMARY KEY,
  venue_id              TEXT NOT NULL REFERENCES venues(id),
  order_id              TEXT NOT NULL REFERENCES table_orders(id),
  shift_id              TEXT REFERENCES cash_shift_sessions(id),
  doc_type              TEXT NOT NULL CHECK (doc_type IN ('nota_consumo','factura_fiscal')),
  correlative           INTEGER NOT NULL,
  fiscal_control_number TEXT,        -- para factura fiscal
  billing_driver        TEXT NOT NULL,  -- 'internal_receipt' | 'seniat_digital' | 'seniat_printer'
  payload               TEXT NOT NULL,  -- JSON snapshot completo del comprobante
  status                TEXT NOT NULL DEFAULT 'issued' CHECK (status IN ('issued','voided')),
  issued_by             TEXT REFERENCES users(id),
  voided_by             TEXT REFERENCES users(id),
  voided_at             INTEGER,
  event_uuid            TEXT NOT NULL UNIQUE,
  issued_at             INTEGER NOT NULL,
  UNIQUE (venue_id, doc_type, correlative)
);

-- Configuración del add-on fiscal SENIAT (opcional)
CREATE TABLE fiscal_config (
  venue_id              TEXT PRIMARY KEY REFERENCES venues(id),
  provider              TEXT NOT NULL CHECK (provider IN ('imprenta_digital','impresora_fiscal')),
  snat_provider_number  TEXT,        -- Prov. SNAT/2024/000102 o Prov. 0071
  rif                   TEXT,
  fiscal_printer_serial TEXT,
  api_key_encrypted     TEXT,        -- AES-256-GCM
  fiscal_addon_enabled  INTEGER NOT NULL DEFAULT 0,
  created_at            INTEGER NOT NULL,
  updated_at            INTEGER NOT NULL
);

-- ---------------------------------------------------------------------------
-- Caja, turno y Corte Z
-- ---------------------------------------------------------------------------
CREATE TABLE cash_shift_sessions (
  id                    TEXT PRIMARY KEY,
  venue_id              TEXT NOT NULL REFERENCES venues(id),
  opened_by             TEXT NOT NULL REFERENCES users(id),
  closed_by             TEXT REFERENCES users(id),
  opening_amount_minor  INTEGER NOT NULL DEFAULT 0,
  expected_total_minor  INTEGER NOT NULL DEFAULT 0,
  closing_amount_minor  INTEGER,
  difference_minor      INTEGER,
  status                TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  opened_at             INTEGER NOT NULL,
  closed_at             INTEGER
);

CREATE TABLE z_reports (
  id           TEXT PRIMARY KEY,
  venue_id     TEXT NOT NULL REFERENCES venues(id),
  shift_id     TEXT NOT NULL REFERENCES cash_shift_sessions(id),
  correlative  INTEGER NOT NULL,
  payload      TEXT NOT NULL,       -- JSON: totales por moneda, IVA, IGTF, arqueo
  generated_by TEXT NOT NULL REFERENCES users(id),
  generated_at INTEGER NOT NULL,
  UNIQUE (venue_id, correlative)
);

-- ---------------------------------------------------------------------------
-- Auditoría encadenada + confiabilidad (outbox/idempotencia/replicación)
-- ---------------------------------------------------------------------------
-- entry_hash = HMAC-SHA256(prev_hash + timestamp + actor_id + payload)
-- calculado en el servidor con clave anclada al keyring del SO (fuera de la BD).
CREATE TABLE audit_logs (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT,
  prev_hash  TEXT NOT NULL,
  entry_hash TEXT NOT NULL,
  timestamp  INTEGER NOT NULL,
  actor_id   TEXT,
  actor_role TEXT,
  action     TEXT NOT NULL,
  entity     TEXT,
  entity_id  TEXT,
  payload    TEXT,                  -- JSON
  ip         TEXT,
  event_uuid TEXT NOT NULL UNIQUE
);

-- Cola de eventos para replicación asíncrona a la nube (R2/S3)
CREATE TABLE outbox_events (
  id               TEXT PRIMARY KEY,
  event_uuid       TEXT NOT NULL UNIQUE,
  event_type       TEXT NOT NULL,
  aggregate_type   TEXT NOT NULL,
  aggregate_id     TEXT NOT NULL,
  payload          TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending','processing','sent','failed','dead')),
  retry_count      INTEGER NOT NULL DEFAULT 0,
  next_attempt_at  INTEGER,
  last_error       TEXT,
  created_at       INTEGER NOT NULL,
  last_attempt_at  INTEGER
);

-- Claves de idempotencia (event_uuid del cliente -> respuesta ya calculada)
CREATE TABLE idempotency_keys (
  key        TEXT PRIMARY KEY,      -- == event_uuid enviado por el cliente
  response   TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

-- Estado del worker de respaldo/replicación
CREATE TABLE replication_state (
  id                  INTEGER PRIMARY KEY CHECK (id = 1),
  last_snapshot_at    INTEGER,
  last_replicated_seq INTEGER,
  snapshot_path       TEXT,
  status              TEXT,
  updated_at          INTEGER NOT NULL
);

-- Configuración por venue (KV): fiscal_addon_enabled, tasa BCV default, etc.
CREATE TABLE settings (
  venue_id   TEXT NOT NULL REFERENCES venues(id),
  key        TEXT NOT NULL,
  value      TEXT NOT NULL,         -- JSON o string
  updated_by TEXT REFERENCES users(id),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (venue_id, key)
);
-- ---------------------------------------------------------------------------
-- Índices
-- ---------------------------------------------------------------------------
CREATE INDEX idx_products_venue      ON products(venue_id, is_active);
CREATE INDEX idx_products_category   ON products(category_id);
CREATE INDEX idx_tables_venue        ON tables(venue_id);
CREATE INDEX idx_orders_table_status ON table_orders(table_id, status);
CREATE INDEX idx_orders_venue        ON table_orders(venue_id, status);
CREATE INDEX idx_order_items_order   ON order_items(order_id);
CREATE INDEX idx_payments_order      ON payments(order_id);
CREATE INDEX idx_sessions_token      ON sessions(token_hash);
CREATE INDEX idx_sessions_table      ON sessions(table_id, kind, revoked_at);
CREATE INDEX idx_draft_session       ON draft_cart_items(session_id);
CREATE INDEX idx_audit_seq           ON audit_logs(seq);
CREATE INDEX idx_outbox_status       ON outbox_events(status, next_attempt_at);
CREATE INDEX idx_exchange_rates      ON exchange_rates(venue_id, currency_from, currency_to, valid_from);
CREATE INDEX idx_call_requests       ON call_requests(venue_id, status, created_at);
CREATE INDEX idx_receipts_order      ON receipts(order_id);

-- ---------------------------------------------------------------------------
-- Triggers de inmutabilidad (defensa en profundidad)
-- ---------------------------------------------------------------------------
-- audit_logs y z_reports: append-only estricto
CREATE TRIGGER trg_audit_no_update BEFORE UPDATE ON audit_logs
BEGIN SELECT RAISE(ABORT, 'audit_logs es append-only'); END;
CREATE TRIGGER trg_audit_no_delete BEFORE DELETE ON audit_logs
BEGIN SELECT RAISE(ABORT, 'audit_logs es append-only'); END;
CREATE TRIGGER trg_zreport_no_update BEFORE UPDATE ON z_reports
BEGIN SELECT RAISE(ABORT, 'z_reports es inmutable'); END;
CREATE TRIGGER trg_zreport_no_delete BEFORE DELETE ON z_reports
BEGIN SELECT RAISE(ABORT, 'z_reports es inmutable'); END;

-- receipts: anular se hace con flag, nunca borrar
CREATE TRIGGER trg_receipts_no_delete BEFORE DELETE ON receipts
BEGIN SELECT RAISE(ABORT, 'receipts no puede eliminarse'); END;

-- order_items confirmados (locked=1): campos económicos inmutables
CREATE TRIGGER trg_order_items_immutable
BEFORE UPDATE OF unit_price_minor, quantity, product_id, product_snapshot,
                 exento, iva_bps, igtf_bps, event_uuid ON order_items
WHEN OLD.locked = 1
BEGIN
  SELECT RAISE(ABORT, 'order_items confirmados: campos inmutables');
END;
CREATE TRIGGER trg_order_items_no_delete BEFORE DELETE ON order_items
BEGIN SELECT RAISE(ABORT, 'order_items no puede eliminarse'); END;
