# Poner BarraLAN en un local

Todo vive en la PC de la caja. No hace falta VPS: la base de datos, las ventas y los
respaldos están en el local. Internet solo se usa para que los clientes abran el menú
desde datos móviles (Cloudflare Tunnel) y, si quieres, para la factura por imprenta digital.

## Qué se necesita

| Cosa | Para qué | Costo |
| --- | --- | --- |
| PC de caja (Windows 10/11 o Ubuntu) con 4 GB de RAM | Corre la app y el servidor | la que tengas |
| UPS para la PC y el router | Que un apagón no corte el turno | ~ 60–120 USD |
| Router con Wi-Fi de personal y Wi-Fi de invitados aislado | Meseros por un lado, clientes por otro | el del local |
| Pendrive o disco USB fijo en la PC | Segunda copia de los respaldos | ~ 10 USD |
| Impresoras térmicas de red 80 mm (opcional) | Comandas y tickets | — |
| Dominio propio (opcional) | QR fijos que funcionan desde datos móviles | ~ 10 USD/año |
| Cloudflare Tunnel | Publicar el menú sin abrir puertos | gratis |

## 1. Instalar

### Windows

1. Descarga el instalador `BarraLAN_x.y.z_x64-setup.exe` (GitHub → Actions → última
   ejecución de CI en `main` → artefacto *BarraLAN-instalador-windows*).
2. Instálalo. Queda en el menú de inicio y arranca solo al encender la PC.
3. Al abrirlo por primera vez pide nombre y PIN del administrador. Esa pantalla solo
   aparece en la propia PC de caja, nunca a través del túnel.

Cerrar la ventana no apaga el servidor (los meseros siguen trabajando). Para apagarlo de
verdad: icono de BarraLAN junto al reloj → *Apagar servidor y salir*.

La carpeta de datos está en `%APPDATA%\ve.barralan.pos` (botón *Carpeta de datos* en el
mismo icono). Ahí está `config.json`:

```json
{
  "port": 8080,
  "backupDays": 3,
  "backupMirror": "E:\\respaldos-barralan",
  "backupKey": "una frase larga que anotas en papel",
  "fiscalSpool": "",
  "fiscalCmd": "",
  "origin": "https://menu.tubar.com"
}
```

Después de editarlo, apaga desde el icono y vuelve a abrir la app.

### Linux (Ubuntu/Debian)

```bash
git clone https://github.com/Yochi22/app-bares-restaurantes.git
```

```bash
sudo bash app-bares-restaurantes/deploy/install.sh --admin-name Ana --admin-pin 482915 --backup-mirror /media/usb/respaldos --backup-key "frase larga"
```

El instalador corre todas las pruebas antes de dejar la versión instalada; si alguna falla,
no toca lo que ya estaba andando. Volver a ejecutarlo actualiza sin tocar la base.
La configuración queda en `/etc/barralan.env` y los datos en `/var/lib/barralan`.

## 2. Red del local

- La PC de caja con IP fija (reserva DHCP en el router), por ejemplo `192.168.1.10`.
- Meseros en el Wi-Fi de personal entran a `http://192.168.1.10:8080`.
- Wi-Fi de invitados con aislamiento de clientes activado: desde ahí no se llega a la caja.
- El puerto 8080 no se abre en el router. Nunca.

## 3. Menú desde datos móviles (Cloudflare Tunnel)

1. Cuenta gratis en Cloudflare y el dominio apuntando a Cloudflare.
2. Zero Trust → Networks → Tunnels → *Create a tunnel* → copia el token.
3. *Public hostname*: `menu.tubar.com` → `http://localhost:8080`.
4. En la PC de caja:
   - Windows: instala `cloudflared` y ejecuta `cloudflared service install TOKEN`.
   - Linux: `sudo bash deploy/install.sh --tunnel-token TOKEN`.
5. Pon `origin` (o `BARRALAN_ORIGIN`) con `https://menu.tubar.com` e imprime los QR desde
   Gerencia → QR de mesas.

Si se cae la fibra, el túnel vuelve solo cuando haya internet (también por el hotspot de un
celular conectado a la PC). El salón sigue trabajando por el Wi-Fi mientras tanto.

En Cloudflare conviene una regla de rate limiting sobre `/api/` (por ejemplo 60 peticiones
por minuto por IP) y dejar el WAF administrado activo.

## 4. Primer día

1. Gerencia → Ajustes: nombre del local, RIF, dirección, impresoras (botón *Probar*).
2. Gerencia → Inicio → Equipo: un usuario por persona, cada uno con su PIN.
3. Gerencia → Catálogo: productos y precios (los precios incluyen IVA).
4. Cada mañana: Gerencia → tasa del día.
5. Al cerrar: Caja → Corte de caja → contar lo que hay por método → *Cerrar turno*.

## 5. Respaldos

- Cada 3 días. Se cuenta desde el último respaldo, aunque la PC se apague todas las noches:
  si al encender o al apagar ya pasaron 3 días, se hace uno. Se cambia con `"backupDays"` en
  `config.json` (`1` = diario, `0` = nunca automático) o `BARRALAN_BACKUP_EVERY` (minutos) en Linux.
- Con 3 días, si el disco de la caja se daña se pueden perder hasta 3 días de ventas. Antes de algo
  riesgoso (mudanza, formateo, actualización de Windows) haz uno a mano: **Ajustes → Respaldos → Respaldar ahora**.
- Cada respaldo pesa poco (comprimido): un local con meses de ventas ocupa unos pocos MB.
- Se guardan las últimas 24 horas completas y uno por día durante 30 días.
- Con `backupKey` / `--backup-key` van cifrados (AES-256-GCM). Sin esa frase no se pueden
  restaurar: anótala en papel y guárdala fuera de la caja.
- *Respaldar ahora* y la lista de respaldos están en Gerencia → Ajustes.

### Si los datos se dañan (corte de luz, disco)

BarraLAN no arranca vacío ni escribe encima: en la PC de caja aparece una pantalla que explica qué pasó
y deja restaurar un respaldo con un botón. Desde otros equipos solo se ve un aviso de mantenimiento.
Se pierde lo hecho después de ese respaldo; si después se emitieron facturas fiscales, revisa la
numeración antes de seguir. Lo dañado queda en la carpeta `datos-dañados-…`, junto a la base.

### Restaurar (la PC se murió)

En la PC nueva instala BarraLAN y apágalo desde el icono (o `sudo systemctl stop barralan`).
Luego, desde la carpeta del programa:

```bash
BARRALAN_BACKUP_KEY="frase larga" node server/backup.mjs restore E:/respaldos-barralan/barralan-AAAAMMDD-HHMMSSmmm.sqlite.gz.enc --db RUTA/barralan.sqlite
```

`RUTA` es la carpeta de datos (`%APPDATA%\ve.barralan.pos` en Windows,
`/var/lib/barralan` en Linux). La base anterior queda como `.antes-de-restaurar`.
Vuelven mesas abiertas, ventas, correlativos, cortes Z y ajustes. El token de la imprenta
digital hay que volver a cargarlo si cambió la PC (está cifrado con una llave de esa máquina).

`npm test` ensaya este procedimiento completo en cada cambio.

## 6. Comprobar que todo está bien

```bash
npm test
```

Con el local ya funcionando, desde un celular con datos móviles:

- `https://menu.tubar.com/api/health` no debe mostrar IPs internas.
- `https://menu.tubar.com/login` con un PIN errado 5 veces bloquea esa cuenta unos minutos.
- `http://IP-PUBLICA-DEL-LOCAL:8080` no debe abrir (el puerto no está publicado).

## 7. Riesgos que siguen ahí

- Si roban la PC, se llevan la base. Usa cifrado de disco (BitLocker / LUKS).
- Meseros y caja usan PIN de 4 a 8 dígitos; gerencia y administración, de 6 a 8 (la app no acepta menos). No se aceptan PIN repetidos (111111) ni consecutivos (123456).
- Sin UPS, un apagón en medio de un cobro puede dejar la impresora a medias. La venta queda
  guardada; el ticket se reimprime desde Caja → Últimos cobros.
