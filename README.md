# backmarket-monitor

Vigila en backmarket.es el iPhone 16 Pro de 128 GB en estado Excelente o Prémium con batería nueva por menos de 650 €. Cada hora (±10 %) abre Chrome fuera de la pantalla y lee el precio de cada variante. Si alguna cumple, avisa por Telegram y con una notificación de macOS.

## Uso

Funciona como un servicio de launchd (`~/Library/LaunchAgents/com.alorle.backmarket-monitor.plist`). Arranca al iniciar sesión y se reinicia si falla.

- Ver el log: `tail -f monitor.log`
- Parar: `launchctl bootout gui/$(id -u)/com.alorle.backmarket-monitor`
- Arrancar o reiniciar después de un cambio: ejecuta el comando de parar y después `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.alorle.backmarket-monitor.plist`
- Tests: `npm test`

## Telegram

Rellena `TELEGRAM_BOT_TOKEN` y `TELEGRAM_CHAT_ID` en `.env` y reinicia el servicio. Sin token, solo hay notificaciones de macOS.

## Configuración

Variables de entorno (en `.env`):

- `MAX_PRICE` (650): precio máximo estricto, después de aplicar el mejor código promocional de la página.
- `INTERVAL_MINUTES` (60): minutos entre comprobaciones.
- `DEBUG=1`: escribe en el log todas las ofertas leídas.

El resto (capacidad, estados, SIM excluidas, pausa entre páginas) está en el objeto `config` de `monitor.mjs`.

## Códigos promocionales

El monitor busca en el texto de la página frases como «5% … código REGALO5» o «40 € … código AHORRA40». Resta el mejor descuento al precio. No comprueba las condiciones del código (modelos, importe mínimo, fechas): la notificación lo indica.

## Bloqueos

Si Cloudflare bloquea el acceso, el monitor duplica la espera en cada fallo, hasta 8 horas. Al tercer fallo seguido avisa por Telegram, y vuelve a avisar cuando se recupera.

## Cómo funciona

- La página de producto de Back Market lleva en el payload de Nuxt (`pp-pickers`) la oferta seleccionada: `selectedOffer` con precio, estado (`grade`: 9 Prémium, 10 Excelente, 11 Muy bueno, 12 Correcto) y tipo de oferta (`offerType` 7 = batería nueva).
- Al arrancar descubre las variantes de 128 GB (color × tipo de SIM). En cada ciclo carga una página por variante, `/p/gb/<productId>?l=10&offerType=7`; esa página también da el precio de Prémium con batería nueva, si existe. Acepta la oferta solo si `selectedOffer` es de batería nueva, del estado pedido y por debajo del precio. Si la variante no existe, la web muestra otra y el filtro la descarta.
- `seen.json` guarda las ofertas ya notificadas: solo vuelve a avisar si el precio baja.
- `.profile/` es el perfil de Chrome; conserva las cookies que pasan la verificación anti-bot de Back Market. En modo headless la web bloquea el acceso.
