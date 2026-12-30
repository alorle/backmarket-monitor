# backmarket-monitor

Vigila en backmarket.es los iPhone 15 Pro, 16 Pro, 17 Pro y 18 Pro en su capacidad más pequeña (128 GB los dos primeros, 256 GB los otros dos), en estado Excelente con batería nueva. Cada hora (±10 %) abre Chrome fuera de la pantalla y lee el precio de cada variante. Avisa por Telegram cuando un precio baja de su precio ideal, que se fija desde la web para cada modelo o para cada combinación concreta. De partida solo el iPhone 15 Pro tiene uno (600 €); del iPhone 15 Pro no se vigila el Titanio natural.

## Uso

Se despliega en alvi-server con el rol `alorle.home.backmarket_monitor` de homestack. Cada push a `main` pasa los tests y publica `ghcr.io/alorle/backmarket-monitor:latest` (solo linux/amd64: Google Chrome no tiene build de Linux para arm64). La imagen ejecuta Chrome con interfaz sobre una pantalla virtual Xvfb, porque Back Market bloquea Chrome en modo headless.

- Ver el log en alvi-server: `podman logs -f backmarket-monitor` (usuario `services`).
- En local: `node --env-file-if-exists=.env monitor.mjs`. No lo ejecutes a la vez que el servidor: las dos copias comparten IP y Cloudflare acaba bloqueándola.
- Tests: `npm test`

## Histórico y web

Cada comprobación añade a `$DATA_DIR/prices.jsonl` una línea por combinación de color, SIM, estado y tipo de batería. Los datos de Excelente con batería nueva son exactos para cada variante. Los demás estados salen del selector de estados, que apunta a la variante más cercana con stock (a veces de otro color), así que su cobertura es parcial. Cada línea tiene la hora, el precio, el precio final con el mejor código y el código.

El mismo proceso sirve en `PORT` (8080) un dashboard con la mejor oferta de cada modelo y, para el modelo elegido, una tarjeta por combinación (foto del color, precio, tendencia de 24 h y enlace de compra), la evolución del precio y una tabla de mínimos por día. Compara cada precio con el precio oficial de salida del modelo en España (`launchPrice` en `config`). Rutas: `/`, `/prices.jsonl`, `/config.json`, `/ideal.json` y `/health`. Cada fila del histórico guarda también el modelo, el enlace de compra y la foto de catálogo del color.

Los avisos de Telegram llevan la foto del color y el botón «Abrir en Back Market».

## Telegram

`TELEGRAM_BOT_TOKEN` y `TELEGRAM_CHAT_ID` llegan por variables de entorno (en alvi-server, desde el vault de homestack). `TELEGRAM_CHAT_ID` es el ID de tu chat con el bot, no el del bot. Sin token, el monitor solo escribe en el log (y en macOS lanza una notificación).

## Configuración

Variables de entorno:

- `MAX_PRICE` (600): precio ideal inicial del iPhone 15 Pro. Deja de leerse en cuanto se guarda un precio ideal desde la web.
- `INTERVAL_MINUTES` (60): minutos entre comprobaciones.
- `PORT` (8080): puerto de la web.
- `DEBUG=1`: escribe en el log todas las ofertas leídas.

El resto (modelos con su capacidad, precio de salida y colores excluidos, SIM excluidas, pausa entre páginas) está en el objeto `config` de `monitor.mjs`.

## Precios ideales

El aviso salta cuando el precio final, con el mejor código promocional, es menor que el precio ideal. Se editan en la web y se guardan en `$DATA_DIR/ideal.json`:

- El del modelo vale para Excelente con batería nueva, en cualquier color y SIM.
- El de una combinación (color, SIM, estado y batería) solo vale para ella y gana al del modelo. Es la única forma de recibir avisos de otros estados.

Una combinación sin precio ideal se registra pero no avisa. La web no pide contraseña: quien llega a ella puede cambiar los precios ideales, así que no la publiques fuera de la red local.

## Códigos promocionales

El monitor busca en el texto de la página frases como «5% … código REGALO5» o «40 € … código AHORRA40». Busca en todas las páginas de la comprobación, porque el banner no siempre aparece en todas, y resta el mejor descuento al precio de cada oferta. No comprueba las condiciones del código (modelos, importe mínimo, fechas): la notificación lo indica.

## Bloqueos

Si Cloudflare bloquea el acceso, el monitor duplica la espera en cada fallo, hasta 8 horas. Al tercer fallo seguido avisa por Telegram, y vuelve a avisar cuando se recupera.

## Cómo funciona

- La página de producto de Back Market lleva en el payload de Nuxt (`pp-pickers`) la oferta seleccionada: `selectedOffer` con precio, estado (`grade`: 9 Prémium, 10 Excelente, 11 Muy bueno, 12 Correcto) y tipo de oferta (`offerType` 7 = batería nueva).
- Al arrancar descubre las variantes (color × tipo de SIM) de cada modelo en su capacidad. Si las páginas de un modelo no se leen, ese modelo se salta y se reintenta en la siguiente comprobación. En cada ciclo carga una página por variante, `/p/gb/<productId>?l=10&offerType=7`; esa página también da el precio de los demás estados, que se guarda en el histórico. El selector de estados de esa página da un precio por estado; cada uno se guarda con la variante a la que enlaza, y los de variantes no vigiladas se descartan.
- `$DATA_DIR/seen.json` guarda el último precio avisado de cada combinación: solo vuelve a avisar si baja más.
- `$DATA_DIR/.profile/` es el perfil de Chrome; conserva las cookies que pasan la verificación anti-bot de Back Market. 
