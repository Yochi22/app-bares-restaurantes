# Facturación SENIAT

Sin activar nada, cada cobro emite una **Nota de Consumo** (no fiscal) con su propio
correlativo. Para emitir facturas hay dos caminos; los dos ya están programados y solo
falta conectar el del proveedor que contrates.

La factura se crea al cobrar con su número (serie + correlativo) y se envía en segundo
plano. Si la imprenta o la impresora no responden, la venta no se pierde: queda
*pendiente*, se reintenta cada 20 segundos (hasta 10 veces) y el Corte Z avisa cuántas
facturas siguen sin número de control. En Gerencia → Ajustes hay un botón *Reintentar*.

IVA (16 % por defecto, los precios del catálogo ya lo incluyen), productos exentos e
IGTF (3 % sobre la parte pagada en divisas, nunca sobre el vuelto) se calculan en el
servidor. El IGTF se suma al total y la caja lo muestra antes de cobrar.

## Opción A: imprenta digital (API)

Lo que te entrega el proveedor: la URL de su API, el formato que espera y un token.

1. Copia `docs/seniat/perfil-ejemplo.json` y ajústalo al formato del proveedor:
   - `endpoint`: la URL donde se envían las facturas (tiene que ser `https://`).
   - `authHeader` / `authScheme`: cómo va el token. Para `Authorization: Bearer XXX` deja
     los valores del ejemplo; si piden `X-Api-Key: XXX`, usa `"authHeader": "X-Api-Key"`
     y `"authScheme": ""`.
   - `fieldMap`: a la izquierda el campo que pide la imprenta, a la derecha de dónde sale.
   - `itemMap`: lo mismo para cada renglón de la factura.
   - `response.controlNumber`: dónde viene el número de control en la respuesta.
   - `amountsAs`: `"decimal"` (12.50) o `"minor"` (1250).
2. Gerencia → Ajustes → Facturación SENIAT → *Imprenta digital* → **Subir perfil**.
3. Pega el token y **Guardar**. Queda cifrado en la base; nunca vuelve a mostrarse.
4. Completa el RIF del local, marca **Activar** y guarda los ajustes.

Campos disponibles para `fieldMap`: `series`, `number`, `issuedAt`, `tableLabel`,
`cashier`, `grossAmount`, `baseAmount`, `ivaAmount`, `exentoAmount`, `igtfAmount`,
`totalAmount`, `business.name`, `business.rif`, `business.address`, `business.phone`,
`rate.bsPerUsdMicro`, `rate.date`, `payments`.
En `itemMap`: `name`, `qty`, `unitPrice`, `total`, `exento`, `ivaRate`.

Para probar antes de activar, pide al proveedor un ambiente de pruebas y pon esa URL en el
perfil.

## Opción B: impresora fiscal

La impresora fiscal la maneja el programa del fabricante (por ejemplo, el servicio de
The Factory HKA). BarraLAN deja cada factura como un archivo de comandos en una carpeta
y, si lo configuras, llama a un programa para imprimirlo.

1. Instala el programa de la impresora y averigua qué carpeta vigila o qué comando imprime
   un archivo.
2. Configura la carpeta:
   - Windows: `"fiscalSpool": "C:\\FiscalSpool"` en `config.json` (y si hace falta,
     `"fiscalCmd": "C:\\ruta\\al\\programa.exe"`, que recibe la ruta del archivo).
   - Linux: `BARRALAN_FISCAL_SPOOL=/var/lib/barralan/fiscal` en `/etc/barralan.env`.
3. Reinicia BarraLAN. En Ajustes debe decir *Conectada*.
4. Carga la tasa del día (la impresora fiscal factura en bolívares) y activa.

Archivo generado (uno por factura, `SERIE-NUMERO.txt`, latin1, líneas `CRLF`):

```
iS*CONSUMIDOR FINAL
!0000025550 00001000Mojito
3
221000000025550
199
```

`!` = alícuota general, espacio = exento, montos en céntimos de bolívar. Es el formato de
comandos de las impresoras HKA; **antes de usarlo en un local, valídalo con el manual del
modelo exacto**, porque cambia entre modelos y versiones de firmware.

## Qué falta para que sea 100 % real

- Probar con el ambiente de pruebas de la imprenta que contrates y ajustar el perfil.
- Probar el archivo de comandos con la impresora física.
- Cliente con RIF en la factura: hoy todas salen a *Consumidor final*.
