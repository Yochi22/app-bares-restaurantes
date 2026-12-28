# El flujo del salón — quién hace qué

Una sola página para no perderse entre mesero, caja y gerencia. Si algo de esto no
coincide con lo que ves en pantalla, es un error: avísalo.

## 1. Cuatro pantallas, cuatro responsables

| Pantalla | Ruta | Quién la usa | Para qué |
| --- | --- | --- | --- |
| **Salón** | `/mesero` | Mesero (tablet o celular) | Abrir mesas (quedan a su nombre), **asignarse la mesa o liberarla**, dictar el PIN, **marcar lo que ya sirvió**, mirar la cuenta de una mesa con un toque, atender avisos |
| **Caja** | `/caja` | Cajero (laptop del local) | Ver cuentas abiertas, cobro combinado (Zelle + efectivo + Pago Móvil **en bolívares a la tasa del día**), avisos |
| **Gerencia** | `/admin` | Dueño / manager | Ventas, catálogo, **tasa BCV del día**, QR de mesas, auditoría, avisos |
| **Cliente** | `/m/01` | Celular de la mesa | Menú, carrito, *llamar mesero*, *pedir cuenta*, ver si su pedido ya salió |

Las cuatro ven **la misma cuenta en tiempo real**. No hay que recargar nada: el servidor
empuja cada cambio a todos los dispositivos conectados.

## 2. La mesa: dos estados, un token

```
Cerrada ──(mesero abre la mesa)──► Abierta ──(caja cobra todo, o "Cerrar mesa")──► Cerrada
              nace PIN + token         la cuenta vive                        PIN y token mueren
```

- **Abrir mesa** (Salón → *Activar mesa*): elige *compartida* (todos ven la cuenta completa) o
  *individual* (cada quien ve y paga solo lo suyo). Aparece un **PIN de 4 dígitos**; el mesero lo dicta.
- Cada celular entra con el PIN y **su nombre**: tiene su propio carrito y lo que pide queda a su
  nombre. El mesero puede anotar un pedido para una persona o pasar un ítem de una a otra.
- **Cobrar por partes** (Caja): se elige a la persona (o se marcan ítems) y se cobra solo eso, con su
  propia nota. Lo demás queda pendiente. Con *Toda la mesa* se cobra el resto y la mesa se cierra.
  Lo pagado que falta servir sigue en “Por servir”.
- **Cerrar mesa** (Salón → tocar la mesa → *Cerrar mesa*): si no se debe nada, la cierra cualquiera
  del personal. Con consumo sin cobrar, solo caja o gerencia y con motivo: se anula, queda en
  auditoría y el corte lo cuenta como anulación, no como venta.
- El cliente escanea el **QR fijo** de la mesa, escribe el PIN y entra. El QR nunca cambia:
  lo que cambia (y muere al cobrar) es el PIN/token.
- **Cobrar** (Caja): al cerrar la cuenta el PIN y el token se revocan. Un enlace guardado
  de esa visita ya no puede tocar nada.

## 3. El pedido: tres estados de cada ítem

| Estado | Cómo se ve | Quién lo pone |
| --- | --- | --- |
| `pending` | **En preparación** (ámbar) | El sistema, cuando el cliente confirma la ronda |
| `served` | **Servido** (verde) | **El mesero**, al llevar el pedido a la mesa |
| `voided` | **Anulado** (no se cobra) | Manager, desde la cuenta (queda en auditoría con motivo) |

Los precios **siempre** los pone el servidor desde el catálogo: el celular del cliente solo
manda *producto + cantidad*. Nadie puede “editar” el precio de su cuenta.

## 4. Cómo marca el mesero “En preparación” / “Servido”

1. El cliente confirma la ronda en su celular → los ítems nacen **En preparación**.
2. En **Salón** aparece la sección **“Por servir”**, agrupada por mesa, con cada ítem
   pendiente y dos botones:
   - **Servido** → ese ítem pasa a verde.
   - **Servir todo** → toda la mesa de una vez (cuando lleva la bandeja completa).
3. En la misma tarjeta, los ítems ya servidos quedan como etiquetas
   (`2× Mojito ↺`). Un toque en la etiqueta lo **devuelve a preparación** si se equivocó.
4. El cliente ve el cambio **al instante** en “Tu consumo”: *En preparación* → *Servido*.
5. La tarjeta de la mesa en Salón resume el estado: `12 ítems · 2 por servir` y el **total de la
   cuenta** a la vista.
6. Para el detalle completo, **toca la tarjeta de la mesa** (o su botón **Ver cuenta**): se abre
   la cuenta con lo pedido, lo servido, lo pendiente y el total (ver abajo).

No existe un botón “en preparación”: ese estado lo crea el pedido. El mesero solo
confirma lo que ya sirvió (o lo deshace).

### La cuenta de la mesa, en un toque

Tocar una mesa en Salón abre su **cuenta completa** sin salir de la pantalla:

- **Resumen arriba**: cuántos ítems se pidieron, cuántos ya salieron y cuántos faltan, más el
  total de la cuenta y cuánto de ese total ya está servido.
- **Ítems agrupados por ronda**, cada uno con su estado (*En preparación*, *Servido*, *Anulado*),
  precio unitario, total de la línea y la hora en que se sirvió (`servido hace 3 min`).
- **Acciones por ítem**: **Servido** / **↺ Devolver**. Un manager además puede **anular** un ítem
  escribiendo el motivo (queda en auditoría y deja de cobrarse).
- **Servir todo**, **copiar el enlace del menú**, **generar un PIN nuevo** y —para caja o
  gerencia— **Cobrar en Caja**, que salta directo a esa cuenta.
- Si la mesa está **cerrada**, la misma vista muestra la **última cuenta cobrada**: ítems,
  total y con qué métodos se pagó (Zelle, efectivo, Pago Móvil…). Así se responde “¿qué tomó la
  4 anoche?” sin buscar en otra pantalla.

### La tasa del día y el cobro en bolívares

El precio del catálogo vive **en dólares**; la tasa solo sirve para cobrar en bolívares.

1. **Gerencia carga la tasa** (Panel → *Tasa BCV del día*): un número, por ejemplo `36,50`.
   Queda guardado **quién** la cargó, **cuándo** y para **qué día**, y aparece al instante en
   los demás dispositivos (Caja, Salón y la barra superior de todas las pantallas).
2. **La caja teclea en la moneda del método**: Pago Móvil, Punto de venta y Efectivo Bs. van
   **en bolívares**; Zelle, USDT y efectivo USD **en dólares**. Cada línea muestra su
   equivalente antes de cobrar.
3. **Cada pago guarda su tasa**: el pago en Bs. guarda el monto original en Bs., la tasa usada
   y su día. El ticket, la cuenta de la mesa y la auditoría muestran `Bs. 255,61 @ 36,5150`.
4. **Sin tasa no se cobra en Bs.**: si nadie la cargó, la Caja avisa y solo deja cobrar en
   divisas. Nunca se usa un número inventado.
5. **Tasa vieja = aviso, no silencio**: si la tasa cargada es de otro día, Caja y la barra
   superior lo marcan en ámbar (*«es la tasa del 05/12, no la de hoy»*).
6. **Si la tasa cambia a mitad de un cobro**, el servidor rechaza el pago (*«la tasa cambió»*)
   y la caja debe refrescar el monto: así nadie cobra a la tasa de ayer.
7. **Quién puede cambiarla**: solo **gerencia/administración**. La caja y el mesero ven la tasa
   pero no la tocan (el servidor lo rechaza aunque se llame la API a mano).

### El mesero de la mesa

Cada mesa abierta sabe **quién la atiende**, para que con dos o tres meseros nadie se pise.

1. **Abrir la mesa ya la asigna**: quien activa la mesa queda como su mesero (el nombre que se
   escribe al entrar, o el rol si no se escribió ninguno). Gerencia puede abrirla a nombre de
   otro pasando el nombre en el mismo comando.
2. **Se puede pasar de mano**: desde *Ver cuenta* (**Asignarme** / **Liberar mesa**) o desde la
   tarjeta de la mesa en Salón (**Atender esta mesa**). Cada cambio queda en la auditoría como
   `mesa.asignar (Mesa 04 → Ana)` o `mesa.liberar (Mesa 04)`.
3. **“Mis mesas”**: el mesero filtra su propio tablero y ve el número de mesas que atiende; las
   tarjetas ajenas muestran igual el nombre del compañero, así nadie tiene que preguntar.
4. **Caja lo ve**: las pestañas de mesas abiertas en `/caja` y el encabezado de la cuenta dicen
   *Atiende: …* — se sabe a quién buscar si falta un plato.
5. **Al cobrar se limpia**: cerrar la cuenta borra el mesero, para que la próxima visita se
   asigne a quien realmente la atienda (no hereda el nombre de la ronda anterior).
6. **Solo personal**: asignar o liberar exige sesión de personal; un visitante anónimo recibe 401.

## 5. Los avisos de mesa (llamados)

```
Cliente toca "Llamar mesero" ─► pending ─(Atender)─► acknowledged ─(Listo)─► resolved
                                   │                      │
                              suena + banner        sigue visible en ámbar/sky
```

- Lo ve **el mesero, el cajero y el gerente** en el mismo tablero **“Avisos de mesas”**,
  siempre en español: *Llamar al mesero*, *Pedir la cuenta*, *Necesita ayuda*.
- **Atender** = voy en camino (el aviso sigue visible, en azul, para que no se olvide).
- **Listo** = resuelto (desaparece).
- *Pedir la cuenta* tiene dos respuestas: **Voy a la mesa** o **Que pase por caja**. El cliente la ve
  al momento en su celular (y vibra, si el teléfono lo permite). El aviso dice quién la pidió y si es
  *solo su parte* o *toda la mesa*.
- Al cobrar la mesa, sus avisos se borran solos.
- El servidor evita repetidos: si la mesa ya tiene un aviso pendiente del mismo tipo, no
  crea otro (nada de 20 campanitas por tocar dos veces).

### Si nadie atiende

A los **2 minutos** sin respuesta el aviso se pone rojo (“¡Nadie ha respondido!”), sube al principio
de la lista y vuelve a sonar cada 20 segundos en Salón, Caja y Gerencia hasta que alguien conteste.

### Sonido

- Suena un timbre fuerte, tres veces, en las pantallas de personal cuando entra un aviso nuevo.
- Se enciende y apaga con **🔔 Sonido** (arriba en Salón; barra lateral en Caja y Gerencia).
- Los navegadores no dejan sonar nada hasta que alguien toca la pantalla. Si está bloqueado sale la
  barra amarilla **“Los avisos están en silencio. Toca aquí para que suenen”**; lo que llegó mientras
  tanto suena con ese toque.
- **No suena** con el teléfono bloqueado, en modo silencio o con la app en segundo plano. La pantalla
  de Caja, siempre abierta y con parlante, es la que no debe fallar.
- **Pedido nuevo**: cuando un cliente envía su pedido suenan dos campanadas más graves, distintas de las
  del llamado, y sale de qué mesa es. Lo que anota el propio mesero no suena.
- No suena al abrir la app por lo que ya estaba pendiente.

### Notas para cocina

El cliente escribe la nota de cada producto al revisar su pedido; el mesero, antes de tocar el
producto. Sale en el tablero, en la cuenta y en la comanda impresa (`>> sin cebolla`).

### Dividir

- **Una botella o un plato**: cada parte queda en la cuenta de su persona. El cliente divide solo lo
  que él pidió e incluyéndose; a quien le cargan una parte puede tocar *Deshacer*. El personal divide todo.
- **Toda la cuenta en partes iguales**: el cliente la pide y el mesero o la caja la aplica con un
  toque (**Dividir entre N**). Quien no tiene celular entra como *Persona 1, 2…*
- Los centavos que sobran se reparten: nadie paga más de 1 centavo que otro. Se sirve y se anula
  completo, y no se puede deshacer si alguien ya pagó su parte.

### Pago Móvil

- La **referencia es obligatoria** (mínimo 4 números) y hay que elegir **a qué cuenta llegó**.
- Las cuentas (banco, teléfono, cédula o RIF) las edita gerencia en **Ajustes → Cuentas de Pago Móvil**.
  Si hay una sola, queda elegida; si no hay ninguna, la caja puede cobrar solo con la referencia.
- El **Corte de caja** suma lo recibido en cada cuenta para compararlo con el banco. Cambiar o quitar una
  cuenta no altera los cobros ya hechos y queda en la auditoría.

### Logo, color y fotos

En **Ajustes → Imagen del local**: logo y color, que se ven en el menú, el salón, la caja y los QR.
Las fotos de los platos se suben en **Catálogo**; se achican solas antes de guardarse.

## 6. Recorrido completo en una frase por rol

1. **Mesero**: escribe su nombre, abre la mesa (queda a su nombre) → dicta el PIN → cuando el
   cliente confirma, ve el pedido en “Por servir” → sirve y toca **Servido** → si la mesa pregunta
   “¿cómo voy?”, toca la tarjeta de la mesa y ve la cuenta completa → atiende los avisos que suenen.
2. **Cajero**: ve la cuenta crecer (con su total en Bs. a la tasa del día) → cobra con uno o
   varios métodos → la mesa y el PIN mueren.
3. **Gerente**: carga la tasa BCV del día antes de abrir caja, mira ventas del día, qué se
   vende más, qué está agotado, y quién hizo qué (auditoría). Puede editar catálogo y precios;
   el servidor aplica el nuevo precio a los pedidos siguientes.
4. **Cliente**: escanea el QR, escribe el PIN, arma su ronda, ve el estado de cada ítem y
   pide ayuda sin gritar.

## 7. Lo que todavía no existe (para no prometerlo)

- **Cotización automática del BCV**: hoy la tasa la escribe gerencia a mano (queda quién y
  cuándo). Conectarla a un feed es un add-on, no una promesa.
- El logo no sale en el ticket impreso, solo en pantalla.
- Aviso sonoro **en el celular del cliente** (suena en las pantallas del personal).
