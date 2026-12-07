# Producción — VPS + dominio + Cloudflare + seguridad

Plan para pasar de «demo en la laptop» a «el bar lo usa todos los días», con dominio propio,
HTTPS y sin exponer la caja a cualquiera.

> Atajo mental: **Cloudflare Tunnel + systemd + `--prod`**. No abres puertos en el VPS, no peleas
> con certificados, y el servidor solo escucha en `127.0.0.1`.

## 0. Qué se necesita y cuánto cuesta

| Pieza | Opción recomendada | Coste | Notas |
| --- | --- | --- | --- |
| VPS | Hetzner CX22 (2 vCPU / 4 GB) o Contabo VPS S | 4–6 €/mes | 1 GB basta; 2 GB da aire para backups |
| Dominio | Namecheap / Cloudflare Registrar | 10–15 USD/año | `.com`, `.app` o el que ya tenga el bar |
| Cloudflare | Plan Free + (opcional) Access | 0 USD | Proxy, WAF, rate limit, túnel y TLS |
| Backups | Backblaze B2 / rclone a otro proveedor | ~1 USD/mes | Fuera del mismo VPS, siempre |

Total realista: **≈ 6–8 USD/mes**. El bar paga menos que una caja de cerveza.

## 1. Modelo de despliegue (por qué así)

```
celular del cliente ─┐
tablet del mesero  ──┼─► https://barra.midominio.com  (Cloudflare)
caja de la laptop  ──┘            │
                                  ├─ Cloudflare Tunnel (cloudflared)
                                  ▼
                    127.0.0.1:8080  node server/index.mjs --prod
                                  │
                                  └─ SQLite WAL en /var/lib/barralan/barralan.sqlite
```

Ventajas frente a «abrir el 80/443 en el VPS»:

- No hay puertos de entrada abiertos: si mañana caduca la configuración, no queda nada expuesto.
- TLS y certificados los gestiona Cloudflare; el origen habla HTTP en loopback.
- Puedes activar WAF, rate limiting y Access (login de Google/OTP) sin tocar el código.
- Funciona aunque el bar esté detrás de CGNAT: **el servidor sale hacia Cloudflare**, no al revés.

Alternativa equivalente si prefieres VPS con IP pública: Nginx + certbot o Caddy (sección 4B).

## 2. Preparar el VPS (Ubuntu 24.04)

```bash
# 1. Usuario sin privilegios y llaves SSH (nunca root por contraseña)
ssh root@IP_DEL_VPS
adduser barralan && usermod -aG sudo barralan
rsync --archive --chown=barralan:barralan ~/.ssh /home/barralan
sed -i 's/^#\?PermitRootLogin.*/PermitRootLogin no/; s/^#\?PasswordAuthentication.*/PasswordAuthentication no/' /etc/ssh/sshd_config
systemctl restart ssh

# 2. Cortafuegos: solo SSH. Nada de 80/443 si usas Tunnel.
ufw allow OpenSSH && ufw --force enable
apt update && apt -y upgrade
apt -y install curl git sqlite3 unattended-upgrades
dpkg-reconfigure -plow unattended-upgrades   # parches de seguridad automáticos

# 3. Node 24 LTS (node:sqlite ya no necesita flag)
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt -y install nodejs
node -v    # v24.x
```

Endurecimiento mínimo adicional (`/etc/sysctl.d/99-barralan.conf`):

```ini
net.ipv4.tcp_syncookies = 1
net.ipv4.conf.all.rp_filter = 1
net.ipv4.conf.all.accept_redirects = 0
net.ipv6.conf.all.accept_redirects = 0
```

```bash
sysctl --system
```

## 3. Instalar la aplicación

```bash
sudo mkdir -p /opt/barralan /var/lib/barralan && sudo chown barralan:barralan /opt/barralan /var/lib/barralan
sudo -iu barralan
git clone <tu-repo> /opt/barralan && cd /opt/barralan
npm ci                 # dependencias del workspace web
npm run seed:gen       # genera server/seed.json si falta
npm run web:build      # compila web/dist (esto es lo que sirve el servidor)
npm run test:server && npm run test:security   # 41 + 42 comprobaciones
```

Reglas de oro del despliegue:

- **Sin `--demo`** y sin `--reset`: datos reales.
- `--prod` activa CSP/HSTS, CORS cerrado, límites por IP y bloquea `demo.reset`.
- La base de datos va en `/var/lib/barralan/` (fuera del repo, con permisos del usuario del servicio).
- Actualizar = `git pull && npm ci && npm run web:build && sudo systemctl restart barralan` (la
  base de datos no se toca).
- Si el proyecto todavía no está en un repositorio, súbelo primero a uno **privado** (GitHub/GitLab)
  y clona desde ahí: nunca copies `node_modules` ni `data/*.sqlite` al VPS a mano.

## 4. Servicio systemd (arranque automático y reinicio ante caídas)

`/etc/systemd/system/barralan.service`:

```ini
[Unit]
Description=BarraLAN POS (servidor de sincronizacion)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=barralan
Group=barralan
WorkingDirectory=/opt/barralan
Environment=NODE_ENV=production
Environment=PORT=8080
Environment=BARRALAN_DB=/var/lib/barralan/barralan.sqlite
Environment=BARRALAN_ORIGIN=https://barra.midominio.com
ExecStart=/usr/bin/node server/index.mjs --prod --host 127.0.0.1 --port 8080 --origin https://barra.midominio.com
Restart=always
RestartSec=3
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
ReadWritePaths=/var/lib/barralan
UMask=0077
LimitNOFILE=8192

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now barralan
systemctl status barralan --no-pager
curl -s http://127.0.0.1:8080/api/health    # {"ok":true,...}
journalctl -u barralan -n 50 --no-pager     # logs
```

`--host 127.0.0.1` es deliberado: **el servidor no es alcanzable desde fuera**. Todo entra por
Cloudflare Tunnel (5A) o por Caddy (5B).

## 5A. Dominio + Cloudflare Tunnel (recomendado)

1. **Registrar el dominio** y añadirlo a Cloudflare (plan Free). Cambia los *nameservers* en el
   registrador por los que te dé Cloudflare y espera la propagación (5 min – 24 h).
2. **SSL/TLS → Overview**: modo **Full**. Activa **Always Use HTTPS**, **Automatic HTTPS Rewrites**,
   **Minimum TLS 1.2** y **TLS 1.3**. HSTS: puede quedarse en el servidor (ya manda la cabecera).
3. **Zero Trust → Networks → Tunnels → Create a tunnel** (Cloudflared) → copia el token.
4. En el túnel: **Public hostname** → `barra.midominio.com` → servicio `http://127.0.0.1:8080`.
5. En el VPS:

```bash
curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg | sudo tee /usr/share/keyrings/cloudflare-main.gpg >/dev/null
echo 'deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main' | sudo tee /etc/apt/sources.list.d/cloudflared.list
sudo apt update && sudo apt -y install cloudflared
sudo cloudflared service install <TOKEN_DEL_TUNEL>
systemctl status cloudflared --no-pager
```

6. Comprueba desde tu casa:

```bash
curl -sI https://barra.midominio.com/ | findstr /i "content-security strict-transport x-frame"
curl -s  https://barra.midominio.com/api/health
```

## 5B. Alternativa sin Tunnel (IP pública + Caddy o Nginx)

Solo si el VPS tiene IP pública y no te importa abrir 80/443.

**Caddy** (certificados automáticos, 10 líneas):

```caddyfile
barra.midominio.com {
  encode zstd gzip
  header -Server
  reverse_proxy 127.0.0.1:8080
}
```

```bash
sudo apt -y install caddy && sudo systemctl reload caddy
```

**Nginx** (si ya lo tienes): `proxy_pass http://127.0.0.1:8080;` con `proxy_http_version 1.1;`,
`proxy_buffering off;` (importante para SSE) y `proxy_read_timeout 1h;` en `/api/events`.
Certificado con `certbot --nginx`. Y en el firewall: `ufw allow 80,443/tcp`.

> Con proxy delante arranca con `--prod` (que ya implica `--trust-proxy`), para que los límites por
> IP usen `cf-connecting-ip` / `x-forwarded-for` y no la IP del proxy.

## 6. Reglas en Cloudflare (WAF y rate limiting)

**Security → WAF → Rate limiting rules**:

| Ruta | Límite | Acción | Motivo |
| --- | --- | --- | --- |
| `/api/join` | 20 / 10 min / IP | Block 15 min | Fuerza bruta de PIN |
| `/api/staff/login` | 10 / 10 min / IP | Managed Challenge | Altas de personal sin contraseña |
| `/api/events` | 20 / 1 min / IP | Block 1 min | Inundación de conexiones SSE |
| `/api/*` | 300 / 1 min / IP | Block 1 min | Abuso general |

Además: **Bot Fight Mode ON**, **Email obfuscation**, y a mano el botón **Under Attack Mode** para un
ataque en curso. El servidor ya limita por su cuenta (15 intentos / 2 min por IP y mesa, 20 altas de
personal / 5 min por IP): Cloudflare corta antes de gastar CPU.

**Zero Trust → Access → Applications**: protege `barra.midominio.com/admin*`, `/caja*` y `/mesero*`
con OTP por correo (o Google) y una política con 2–3 correos del bar. Es la forma más rápida de tapar
el pendiente del login de personal sin tocar código (sección 9).


## 7. Respaldos (lo que salva al bar cuando algo se rompe)

La base de datos es un archivo SQLite en modo WAL. Copiarlo «a mano» con `cp` puede dar un archivo
incompleto; usa la API de backup de SQLite:

```bash
sudo mkdir -p /var/backups/barralan
sudo sqlite3 /var/lib/barralan/barralan.sqlite \
  ".backup '/var/backups/barralan/barralan-$(date +%F-%H%M).sqlite'"
```

`/usr/local/bin/barralan-backup.sh` (ejecutable, dueño root):

```bash
#!/usr/bin/env bash
set -euo pipefail
DEST=/var/backups/barralan
mkdir -p "$DEST"
sqlite3 /var/lib/barralan/barralan.sqlite ".backup '$DEST/barralan-$(date +%F-%H%M).sqlite'"
# Rotación: 7 días locales
find "$DEST" -name 'barralan-*.sqlite' -mtime +7 -delete
# Copia fuera del VPS (opcional pero muy recomendado: rclone configurado con B2/S3)
command -v rclone >/dev/null && rclone copy "$DEST" b2:barralan-backups --include 'barralan-*.sqlite'
```

Timer: `/etc/systemd/system/barralan-backup.{service,timer}`

```ini
# barralan-backup.service
[Unit]
Description=Backup BarraLAN
[Service]
Type=oneshot
ExecStart=/usr/local/bin/barralan-backup.sh
```

```ini
# barralan-backup.timer
[Unit]
Description=Backup BarraLAN cada hora
[Timer]
OnCalendar=hourly
Persistent=true
[Install]
WantedBy=timers.target
```

```bash
sudo chmod +x /usr/local/bin/barralan-backup.sh
sudo systemctl enable --now barralan-backup.timer
systemctl list-timers barralan-backup.timer --no-pager
```

**Restaurar** (ensáyalo una vez, un backup que nunca se probó no es un backup):

```bash
sudo systemctl stop barralan
sudo cp /var/backups/barralan/barralan-AAA-MM-DD-HHMM.sqlite /var/lib/barralan/barralan.sqlite
sudo chown barralan:barralan /var/lib/barralan/barralan.sqlite
sudo systemctl start barralan && curl -s localhost:8080/api/health
```

## 8. Operación diaria

| Tarea | Comando / dónde |
| --- | --- |
| Ver si está vivo | `systemctl status barralan`, `curl -s localhost:8080/api/health` |
| Ver errores | `journalctl -u barralan -f` |
| Actualizar la app | `cd /opt/barralan && git pull && npm ci && npm run web:build && npm run test:security && sudo systemctl restart barralan` |
| Reiniciar sin perder datos | `sudo systemctl restart barralan` (el estado vive en SQLite) |
| Saber cuántas sesiones de personal hay | `sqlite3 /var/lib/barralan/barralan.sqlite "select role, count(*) from staff_sessions group by role;"` |
| Ver los últimos comandos | `sqlite3 /var/lib/barralan/barralan.sqlite "select at, actor, type, ok from commands order by id desc limit 20;"` |
| Rotar PIN de una mesa | Panel → Mesero → rotar PIN (o cobrar y volver a abrir) |
| Cambiar el dominio | `--origin` + `BARRALAN_ORIGIN` en el unit + `systemctl daemon-reload` |

Monitorización mínima y gratis: **UptimeRobot** o **Better Stack** apuntando a
`https://barra.midominio.com/api/health` cada 5 min (espera `ok:true`). Y en Cloudflare, alertas de
errores 5xx por correo.

### Si algo se ve raro al pasar a `--prod`

`--prod` añade una CSP estricta (`script-src 'self'`, `connect-src 'self'`). Si una pantalla deja de
funcionar solo en producción, abre la consola del navegador: verás exactamente qué origen bloqueó.
Para diagnosticar sin tocar código, arranca un momento **sin** `--prod` en el VPS escuchando solo en
`127.0.0.1` (nadie de fuera llega) y compara. Nunca dejes el servidor sin `--prod` accesible desde
internet.


## 9. Pruebas de seguridad

### 9.1 Automáticas (las que ya existen)

```bash
npm test            # prueba de humo (29) + seguridad (32)
npm run test:security
```

`server/security-test.mjs` arranca el servidor con `--prod` y comprueba, entre otras cosas:

| Qué | Resultado esperado |
| --- | --- |
| `/api/health` | no revela las IP internas del local |
| Cabeceras | `nosniff`, `X-Frame-Options`, `Referrer-Policy`, CSP y HSTS |
| SPA y assets | `/m/01` devuelve la app y los assets van con caché inmutable |
| CORS | un origen ajeno **no** recibe `Access-Control-Allow-Origin` |
| Vista pública | cero `clientToken`, cero `joinCode`, sin cuentas ni auditoría |
| Token inválido | 401 en `/api/state`, `/api/state?staff=` y `/api/events` |
| Comando de personal sin sesión | 401 (no se degrada a público) |
| Sesión de personal caducada | 401 (TTL de 12 h verificada en cada uso) |
| `demo.reset` en producción | 404 / comando rechazado |
| Path traversal (`/..%2f`, `/%2e%2e`) | 400/403/404 y sin filtrar código fuente |
| `TRACE`, `PUT` | 405 |
| PIN: 16 intentos | el 16.º es 429 |
| Inyección en `tableId` | rechazada |
| Payload de 9 MB | rechazado |
| SSE anónimo | primer evento con `scope:"public"` y sin tokens |

### 9.2 Manuales, contra el dominio real

```powershell
# 1. Vista pública limpia (no debe aparecer nada)
curl.exe -s https://barra.midominio.com/api/state | Select-String -Pattern 'clientToken|joinCode'

# 2. Fuerza bruta de PIN (debe empezar a devolver 429)
1..20 | ForEach-Object {
  curl.exe -s -o NUL -w "%{http_code} " -X POST https://barra.midominio.com/api/join `
    -H "content-type: application/json" -d '{\"tableId\":\"01\",\"code\":\"0000\"}'
}

# 3. Mesa ajena: token de la mesa 02 pidiendo la 01 (debe volver scope "public")
curl.exe -s "https://barra.midominio.com/api/state?m=01&t=TOKEN_DE_02" | Select-String viewerTable

# 4. Comando de personal sin sesión (401)
curl.exe -s -o NUL -w "%{http_code}`n" -X POST https://barra.midominio.com/api/cmd `
  -H "content-type: application/json" -d '{\"type\":\"pin.rotate\",\"payload\":{\"tableId\":\"01\"}}'

# 5. Inyección en cabecera (401)
curl.exe -s -o NUL -w "%{http_code}`n" -H "x-staff-token: ../../etc/passwd" https://barra.midominio.com/api/state

# 6. Inundación de SSE: abrir 30 conexiones y mirar memoria/CPU en el VPS
for ($i=0; $i -lt 30; $i++) { Start-Job { curl.exe -s -N https://barra.midominio.com/api/events } | Out-Null }
ssh barralan@vps "free -m; ss -tn state established '( sport = :8080 )' | wc -l"
Get-Job | Stop-Job; Get-Job | Remove-Job
```

También, una vez por release:

- **securityheaders.com** y **ssllabs.com/ssltest** sobre el dominio: objetivo A/A+.
- `npm audit --omit=dev` en el VPS (el servidor no tiene dependencias de runtime; el frontend sí).
- Cloudflare → **Security → Events**: confirma que los 429 son de bots y no del personal.
- Revisar `staff_sessions`: sesiones de roles que nadie abrió = alguien probando `/api/staff/login`.


## 10. Riesgos conocidos (leer antes de exponer el dominio)

1. **El login de personal no pide contraseña** (el más importante). Cualquiera que llegue a
   `/api/staff/login` puede abrirse una sesión de «admin». Mitigación inmediata: Cloudflare Access
   en `/admin*`, `/caja*` y `/mesero*` + límite agresivo en `/api/staff/login` + vigilar la tabla
   `staff_sessions`. Arreglo definitivo: PIN/contraseña por empleado y RBAC en el servidor
   (siguiente iteración de código).
2. **El token de mesa viaja en la URL** (`/m/01?m=m-01&t=…`). Riesgo de fuga por `Referer`,
   historial o capturas de pantalla. Mitigado con `Referrer-Policy: same-origin`, HTTPS, tokens
   efímeros que mueren al cobrar y ámbito por mesa en el servidor. Mejora pendiente: cookie
   `HttpOnly; Secure; SameSite=Lax` (y entonces habrá que añadir protección CSRF) o cabecera
   `Authorization`.
3. **PIN de 4 dígitos** (10 000 combinaciones). Con 15 intentos / 2 min por mesa más el límite del
   borde, la fuerza bruta no es viable; en un bar de mucho tráfico, subir a 6 dígitos.
4. **Sesión de personal de 12 h** sin botón «cerrar sesión» en la UI: conviene añadirlo (revocando
   el token en el servidor) antes de tener varios empleados.
5. **Un solo proceso Node**: si se cae, systemd lo levanta en 3 s. No hay alta disponibilidad; para
   un bar es suficiente y está documentado aquí.
6. **Backups sin probar**: haz un ensayo de restauración antes de la primera semana real.
7. **Modo demo**: nunca arrancar con `--demo` en producción (el test bloquea `demo.reset`, pero no
   impide arrancar en demo por error: revisa el `ExecStart`).

## 11. Checklist de salida a producción

- [ ] VPS creado, SSH solo con llaves, root sin login, `ufw` activo, parches automáticos.
- [ ] Node 24 instalado; `npm ci && npm run web:build` sin errores.
- [ ] `npm test` en verde en el VPS.
- [ ] `barralan.service` habilitado, con `--prod` (sin `--demo`), base en `/var/lib/barralan`.
- [ ] `cloudflared` conectado y `https://barra.midominio.com` responde.
- [ ] SSL/TLS en **Full**, Always Use HTTPS, Minimum TLS 1.2.
- [ ] Cabeceras verificadas con `curl -sI` (CSP, HSTS, nosniff, X-Frame-Options).
- [ ] Rate limit en Cloudflare para `/api/join`, `/api/staff/login`, `/api/events`.
- [ ] Cloudflare Access protegiendo `/admin*`, `/caja*` y `/mesero*`.
- [ ] Backup horario + copia fuera del VPS + **restauración probada una vez**.
- [ ] Monitor externo apuntando a `/api/health` con alerta por correo.
- [ ] QR impresos con el dominio (`https://barra.midominio.com/m/01`, …).
- [ ] Personal formado: el PIN se dicta, no se escribe en la mesa; el enlace de WhatsApp no se
      comparte fuera del bar.

## 12. Orden sugerido de trabajo

| Fase | Qué | Tiempo |
| --- | --- | --- |
| 0 | Demo hoy en la laptop (`docs/DEMO_RAPIDA.md`) | 10 min |
| 1 | Comprar dominio y VPS; desplegar con Tunnel + systemd | 2–3 h |
| 2 | Cloudflare: TLS, WAF, rate limits, Access en el panel | 1 h |
| 3 | Backups + restauración de prueba + monitor externo | 1 h |
| 4 | Pruebas de seguridad manuales de la sección 9.2 | 1 h |
| 5 | **Código**: contraseña/PIN de personal, cookie de sesión de mesa, botón «salir» | 1 día |
| 6 | Piloto real una semana con 1–2 mesas y una caja | — |

Las fases 1–4 caben en una tarde. La fase 5 es la que convierte esto en un producto que puede estar
en internet sin sobresaltos.

