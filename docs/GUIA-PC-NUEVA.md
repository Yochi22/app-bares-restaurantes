# Guía: instalar BarraLAN en un local nuevo

Tiempo total: 1 a 2 horas. Hazlo con el local cerrado.

## Antes de ir al local

- [ ] Descarga el instalador: GitHub → **Actions** → último **CI** en verde → **Artifacts** →
      **BarraLAN-instalador-windows** (es un `.zip`; adentro está el `.exe`). Llévalo en un pendrive.
- [ ] Crea un Gmail para el local (ej. `tascaelpuerto.pos@gmail.com`). Lo usarás para Tailscale.
- [ ] Pide al dueño: nombre del local, RIF, dirección, teléfono, lista de productos con precios
      y lista del personal (nombre y cargo).
- [ ] Confirma que tienen UPS para la PC de caja y el router.

## 1. Preparar la PC de caja

1. Windows actualizado y con fecha y hora correctas.
2. Configuración → Sistema → Energía: **nunca suspender** ni apagar la pantalla automáticamente
   (si la PC se duerme, los meseros se quedan sin servidor).
3. **Windows 11:** Seguridad de Windows → Control de aplicaciones y del explorador →
   Control inteligente de aplicaciones. Si está **Activado** o en **Evaluación**, ponlo en
   **Desactivado** (no se puede volver a activar sin reinstalar Windows; el antivirus sigue
   funcionando). Mientras el instalador no esté firmado, sin este paso no se instala.

## 2. Router

1. Entra al router (`192.168.1.1` o `192.168.0.1`) y cambia la clave de administrador.
2. **Wi-Fi de personal:** WPA2/WPA3, clave larga. Solo caja, meseros e impresoras.
3. **Wi-Fi de invitados:** activado, *acceso a la red local* **apagado**, *aislamiento* **encendido**.
4. **Reserva DHCP:** la PC de caja con IP fija (ej. `192.168.1.10`), impresoras `.50`, `.51`.
5. Sin puertos abiertos. WPS y UPnP apagados.
6. Conecta la PC de caja al Wi-Fi de personal (mejor por cable).

**Router Xiaomi:** se entra por `192.168.31.1` (o la app Mi WiFi / Xiaomi Home), así que las IP serán `192.168.31.x`.
La red de clientes se crea en **Ajustes → Wi-Fi de invitados**, no separando 2,4 GHz y 5 GHz: dos redes con distinta clave
por banda siguen siendo la misma red y no aíslan nada. El Wi-Fi de invitados de Xiaomi ya viene aislado; no tiene interruptor.
Para comprobarlo: con un teléfono en la red de invitados abre `http://IP-DE-LA-CAJA:8080` — **no debe cargar**.

## 3. Instalar BarraLAN

1. Copia el `.exe` a la PC y ábrelo. Si aparece "Windows protegió su PC":
   **Más información → Ejecutar de todas formas**.
2. Termina la instalación y abre BarraLAN.
3. Crea el **administrador** (nombre del dueño o encargado, PIN de 6 dígitos).
   Anota el PIN y entrégaselo al dueño.

## 4. Respaldos

1. Icono de BarraLAN junto al reloj → **Carpeta de datos** → abre `config.json` con el Bloc de notas.
2. Llena:
   ```json
   {
     "port": 8080,
     "backupEvery": 60,
     "backupMirror": "C:\\Users\\USUARIO\\OneDrive\\respaldos-barralan",
     "backupKey": "frase larga para este local",
     "fiscalSpool": "",
     "fiscalCmd": "",
     "origin": ""
   }
   ```
   - `backupMirror`: carpeta de OneDrive o Google Drive de esa PC (o `""` si no hay).
   - `backupKey`: una frase **distinta para cada local**. Anótala en papel y entrégasela al
     dueño. Sin ella no se pueden restaurar los respaldos.
3. Guarda. Icono → **Apagar servidor y salir** → abre BarraLAN otra vez.

## 5. Menú por datos móviles (Tailscale)

1. Instala Tailscale (tailscale.com/download) y entra con el **Gmail del local**.
2. En el panel web de Tailscale:
   - **Machines** → la PC → **Edit machine name** → nombre del local (ej. `tascaelpuerto`).
   - **DNS** → activa **MagicDNS** y **HTTPS Certificates**.
   - Activa **Funnel** cuando el panel lo ofrezca.
3. Icono de Tailscale junto al reloj → **Preferences** → marca **Run unattended**.
4. PowerShell como administrador:
   ```bash
   tailscale funnel --bg 8080
   ```
   Anota la dirección que muestra (ej. `https://tascaelpuerto.gato-azul.ts.net`).
5. En `config.json` pon esa dirección en `"origin"`, guarda, apaga y vuelve a abrir BarraLAN.

## 6. Configurar el local en la app

1. **Gerencia → Ajustes:** nombre, RIF, dirección, teléfono, pie del ticket.
   Impresoras: `192.168.1.50:9100` → **Probar** → **Guardar ajustes**.
2. **Gerencia → Inicio → Equipo:** una persona por usuario, cada una con su PIN
   (meseros: Mesero; cajeros: Caja; encargado: Gerencia).
3. **Gerencia → Catálogo:** borra los productos de ejemplo y carga los del local
   (precios con IVA incluido).
4. **Gerencia → tasa del día.**
5. **Gerencia → QR de mesas:** crea las mesas, imprime los QR y pégalos.

## 7. Celulares de los meseros

1. Conectados al Wi-Fi de personal, abren `http://192.168.1.10:8080` (la IP de la caja).
2. Menú del navegador → **Agregar a pantalla de inicio**.
3. Cada mesero entra con su nombre y su PIN.

## 8. Prueba completa (antes de entregar)

- [ ] Mesero abre una mesa y dicta el PIN.
- [ ] Con un celular **en datos móviles**, escanea el QR de esa mesa, entra con el PIN y pide algo.
- [ ] El mesero ve el pedido y lo marca servido. La comanda sale en la impresora de cocina.
- [ ] Caja cobra (prueba un pago en Bs. y otro en divisas). Sale el ticket.
- [ ] Caja → **Corte de caja** → **Cerrar turno**. Sale el Corte Z.
- [ ] Gerencia → Ajustes → Respaldos → **Respaldar ahora**: aparece en la lista
      (y en OneDrive, si lo configuraste).
- [ ] En datos móviles, `https://TU-DIRECCION.ts.net/api/health` **no** muestra IPs `192.168…`.
- [ ] Reinicia la PC sin tocar nada: BarraLAN abre solo y el QR sigue funcionando.

## 9. Entregar al dueño (por escrito)

- PIN del administrador.
- Frase de respaldo (`backupKey`).
- Cuenta de Tailscale (Gmail y contraseña).
- Clave del Wi-Fi de personal y del router.

## Rutina diaria del local

- **Al abrir:** Gerencia → tasa del día.
- **Al cerrar:** Caja → Corte de caja → contar → **Cerrar turno**.
- **Cada semana:** Gerencia → Ajustes → revisar que haya respaldos recientes.

## Si algo falla

| Problema | Qué hacer |
| --- | --- |
| Los meseros no cargan la app | La PC está encendida y BarraLAN abierto (icono junto al reloj). Revisa la IP fija. |
| El QR no abre desde datos móviles | `tailscale funnel status` en PowerShell. Si no muestra el 8080, repite el comando del paso 5.4. |
| La impresora no imprime | Ajustes → **Probar**. Revisa que tenga IP fija y esté en el Wi-Fi o cable de personal. |
| Alguien olvidó su PIN | Gerencia → Equipo → cambiar PIN. |
| La PC se dañó | `docs/PRODUCCION.md`, sección 5 (restaurar desde el respaldo). |
