#!/usr/bin/env bash
# Instala BarraLAN en la PC de caja (Ubuntu/Debian) como servicio.
#
#   sudo bash deploy/install.sh --admin-name Ana --admin-pin 482915
#
# Opciones:
#   --source DIR          código ya descargado (por defecto, la carpeta de este script)
#   --repo URL [--branch main]   clona/actualiza desde git en lugar de --source
#   --admin-name N --admin-pin P  primer administrador (solo si no hay personal)
#   --tunnel-token T      instala Cloudflare Tunnel con ese token
#   --backup-mirror DIR   segunda copia de los respaldos (disco USB, otra unidad)
#   --backup-key CLAVE    cifra los respaldos (guárdala aparte: sin ella no se restauran)
#   --skip-tests          no corre las pruebas antes de reiniciar
#
# Volver a ejecutarlo actualiza la app sin tocar la base de datos.
set -euo pipefail

APP=/opt/barralan
DATA=/var/lib/barralan
ENV_FILE=/etc/barralan.env
SOURCE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO="" BRANCH=main ADMIN_NAME="" ADMIN_PIN="" TUNNEL="" MIRROR="" BKEY="" TESTS=1

while [ $# -gt 0 ]; do
  case "$1" in
    --source) SOURCE=$(cd "$2" && pwd); shift 2 ;;
    --repo) REPO=$2; shift 2 ;;
    --branch) BRANCH=$2; shift 2 ;;
    --admin-name) ADMIN_NAME=$2; shift 2 ;;
    --admin-pin) ADMIN_PIN=$2; shift 2 ;;
    --tunnel-token) TUNNEL=$2; shift 2 ;;
    --backup-mirror) MIRROR=$2; shift 2 ;;
    --backup-key) BKEY=$2; shift 2 ;;
    --skip-tests) TESTS=0; shift ;;
    *) echo "opción desconocida: $1"; exit 2 ;;
  esac
done

say() { printf '\n\033[1m▸ %s\033[0m\n' "$*"; }
[ "$(id -u)" -eq 0 ] || { echo "Ejecuta con sudo."; exit 1; }
export DEBIAN_FRONTEND=noninteractive

if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  say "Node.js 24 LTS"
  apt-get update -qq
  apt-get install -y -qq curl ca-certificates >/dev/null
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi
NODE_BIN=$(command -v node)
echo "node $(node -v)"

say "Usuario de servicio y carpetas"
id barralan >/dev/null 2>&1 || useradd --system --home "$APP" --shell /usr/sbin/nologin barralan
mkdir -p "$APP" "$DATA/respaldos" "$DATA/fiscal"
chown -R barralan:barralan "$DATA"
chmod 700 "$DATA"

say "Código"
if [ -n "$REPO" ]; then
  command -v git >/dev/null || apt-get install -y -qq git >/dev/null
  if [ -d "$APP/.git" ]; then
    git -C "$APP" fetch --quiet origin "$BRANCH"
    git -C "$APP" reset --quiet --hard "origin/$BRANCH"
  else
    rm -rf "$APP" && git clone --quiet --branch "$BRANCH" "$REPO" "$APP"
  fi
elif [ "$SOURCE" != "$APP" ]; then
  mkdir -p "$APP"
  tar -C "$SOURCE" --exclude=node_modules --exclude=.git --exclude=data --exclude='src-tauri/target' -cf - . | tar -C "$APP" -xf -
fi
chown -R barralan:barralan "$APP"

say "Dependencias y compilación"
cd "$APP"
npm ci --no-audit --no-fund --loglevel=error
npm run --silent web:build >/dev/null
chown -R barralan:barralan "$APP"

if [ "$TESTS" = 1 ]; then
  say "Pruebas (humo, seguridad, pentest, facturación, respaldos)"
  if ! sudo -u barralan HOME="$APP" npm test --silent >"$DATA/ultima-prueba.log" 2>&1; then
    tail -30 "$DATA/ultima-prueba.log"
    echo "✘ Las pruebas fallaron: NO se instala esta versión. Log: $DATA/ultima-prueba.log"
    exit 1
  fi
  grep -E 'OK|bloqueados' "$DATA/ultima-prueba.log" || true
fi
rm -rf "$APP/data"

say "Configuración"
touch "$ENV_FILE"
chmod 600 "$ENV_FILE"
setvar() {
  grep -v "^$1=" "$ENV_FILE" >"$ENV_FILE.tmp" || true
  [ -n "$2" ] && echo "$1=$2" >>"$ENV_FILE.tmp"
  mv "$ENV_FILE.tmp" "$ENV_FILE"
  chmod 600 "$ENV_FILE"
}
[ -n "$MIRROR" ] && { mkdir -p "$MIRROR"; chown barralan:barralan "$MIRROR"; setvar BARRALAN_BACKUP_MIRROR "$MIRROR"; }
[ -n "$BKEY" ] && setvar BARRALAN_BACKUP_KEY "$BKEY"
grep -q '^BARRALAN_FISCAL_SPOOL=' "$ENV_FILE" || setvar BARRALAN_FISCAL_SPOOL ""

say "Servicio"
sed "s#/usr/bin/node#$NODE_BIN#" deploy/barralan.service >/etc/systemd/system/barralan.service
systemctl daemon-reload
systemctl enable barralan >/dev/null
systemctl restart barralan
for _ in $(seq 1 50); do
  curl -fsS http://127.0.0.1:8080/api/health >/dev/null 2>&1 && break
  sleep 0.2
done
curl -fsS http://127.0.0.1:8080/api/health >/dev/null && echo "✔ servidor respondiendo en el puerto 8080"

if [ -n "$ADMIN_NAME" ] && [ -n "$ADMIN_PIN" ]; then
  if sudo -u barralan node --disable-warning=ExperimentalWarning server/staff.mjs list --db "$DATA/barralan.sqlite" 2>/dev/null | grep -q '[●○]'; then
    echo "ya hay personal: no se crea otro administrador"
  else
    sudo -u barralan node --disable-warning=ExperimentalWarning server/staff.mjs add \
      --db "$DATA/barralan.sqlite" --name "$ADMIN_NAME" --role admin --pin "$ADMIN_PIN"
  fi
fi

if command -v ufw >/dev/null; then
  say "Cortafuegos: 8080 solo desde la red del local"
  for net in 192.168.0.0/16 10.0.0.0/8 172.16.0.0/12; do ufw allow from "$net" to any port 8080 proto tcp >/dev/null; done
fi

if [ -n "$TUNNEL" ]; then
  say "Cloudflare Tunnel"
  if ! command -v cloudflared >/dev/null; then
    mkdir -p --mode=0755 /usr/share/keyrings
    curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg -o /usr/share/keyrings/cloudflare-main.gpg
    echo "deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main" \
      >/etc/apt/sources.list.d/cloudflared.list
    apt-get update -qq && apt-get install -y -qq cloudflared >/dev/null
  fi
  cloudflared service uninstall >/dev/null 2>&1 || true
  cloudflared service install "$TUNNEL"
fi

IP=$(hostname -I 2>/dev/null | awk '{print $1}')
cat <<MSG

✔ BarraLAN instalado.
  En esta PC:      http://localhost:8080
  Meseros (Wi-Fi): http://${IP:-IP-DE-ESTA-PC}:8080
  Datos:           $DATA   (respaldos cada 15 min en $DATA/respaldos)
  Ajustes extra:   $ENV_FILE  (luego: sudo systemctl restart barralan)
MSG
