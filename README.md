# BarraLAN

Punto de venta para bares, tascas y restaurantes en Venezuela. Corre en la PC de la caja,
los meseros usan el celular por el Wi-Fi del local y los clientes piden desde el QR de la mesa.
Si se cae internet, el local sigue trabajando.

- Cobro mixto en Bs., USD, Zelle y USDT con la tasa del día guardada en cada pago.
- Nota de Consumo incluida. Factura SENIAT opcional (imprenta digital o impresora fiscal).
- Comandas y tickets en impresoras térmicas de red (80 mm).
- Corte X y Corte Z con arqueo por método de pago.
- Respaldos automáticos cada 3 días (configurable), cifrados, con copia opcional en otra carpeta o en la nube.
- PIN por empleado, permisos por rol y bitácora que detecta ediciones a mano.

## Qué hay en el repo

| Carpeta | Qué es |
| --- | --- |
| `server/` | El servidor (Node 22+, SQLite, sin dependencias). Sirve la app y la API. |
| `web/` | La app: caja, mesero, cliente y gerencia (React + Vite). |
| `src-tauri/` | App de escritorio para Windows: abre la caja y arranca el servidor. |
| `deploy/` | Instalador para una PC de caja con Linux (servicio systemd). |
| `docs/` | Puesta en marcha, SENIAT y guías de demo. |

## Probarlo

```bash
npm install
npm run serve:demo
```

Abre http://localhost:8080. Personal de la demo: Admin 1111, Gerente 4444, Caja 2222, Mesero 3333.

## Pruebas

```bash
npm test
```

Corre todo contra el servidor real: humo, seguridad, un pentest con ataques concretos,
notas, división de cuenta y llamados, facturación (con una impresora y una imprenta falsas) y un ciclo completo de respaldo y restauración.

## Poner un local a funcionar

Ver [docs/GUIA-PC-NUEVA.md](docs/GUIA-PC-NUEVA.md) (paso a paso) y [docs/PRODUCCION.md](docs/PRODUCCION.md). Para facturar: [docs/SENIAT.md](docs/SENIAT.md).

## Lo que todavía no está probado con equipo real

- Una imprenta digital real (el envío está probado contra un servidor falso con el mismo formato).
- Una impresora fiscal real (se genera el archivo de comandos; falta validarlo con el modelo exacto).
- La app de Windows se compila e instala en CI; en una PC de caja real todavía no se ha usado.
