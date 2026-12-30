import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';

const config = {
  // maxPrice null: the model is only recorded, it never alerts. storage is each model's smallest capacity.
  targets: [
    { model: 'iPhone 15 Pro', seedUrl: 'https://www.backmarket.es/es-es/p/iphone-15-pro', storage: '128 GB', maxPrice: Number(process.env.MAX_PRICE ?? 600), excludedColors: ['Titanio natural'] },
    { model: 'iPhone 16 Pro', seedUrl: 'https://www.backmarket.es/es-es/p/iphone-16-pro', storage: '128 GB', maxPrice: null, excludedColors: [] },
    { model: 'iPhone 17 Pro', seedUrl: 'https://www.backmarket.es/es-es/p/iphone-17-pro', storage: '256 GB', maxPrice: null, excludedColors: [] },
    { model: 'iPhone 18 Pro', seedUrl: 'https://www.backmarket.es/es-es/p/iphone-18-pro', storage: '256 GB', maxPrice: null, excludedColors: [] },
  ],
  // Back Market grade values: 9 = Prémium, 10 = Excelente, 11 = Muy bueno, 12 = Correcto.
  grades: [10],
  // "SIM dual física" models have no Apple Intelligence.
  excludedSims: ['SIM dual física'],
  intervalMinutes: Number(process.env.INTERVAL_MINUTES ?? 60),
  maxBackoffMinutes: 8 * 60,
  pageDelaySeconds: [5, 15],
  port: Number(process.env.PORT ?? 8080),
  telegram: { token: process.env.TELEGRAM_BOT_TOKEN, chatId: process.env.TELEGRAM_CHAT_ID },
};

const NEW_BATTERY = 7;
const dataDir = process.env.DATA_DIR ?? new URL('.', import.meta.url).pathname;
const profileDir = `${dataDir}/.profile`;
const seenFile = `${dataDir}/seen.json`;
const pricesFile = `${dataDir}/prices.jsonl`;
const webFile = new URL('./web/index.html', import.meta.url).pathname;

export function bestPromo(pageText, price) {
  const promos = [];
  for (const m of pageText.matchAll(/(\d+(?:[.,]\d+)?)\s*%[^\n]{0,80}?c[óo]digo:?\s+([A-Z0-9]{3,})/gi)) {
    promos.push({ code: m[2], discount: (price * Number(m[1].replace(',', '.'))) / 100 });
  }
  for (const m of pageText.matchAll(/(\d+(?:[.,]\d+)?)\s*€[^\n%]{0,80}?c[óo]digo:?\s+([A-Z0-9]{3,})/gi)) {
    promos.push({ code: m[2], discount: Number(m[1].replace(',', '.')) });
  }
  return promos.sort((a, b) => b.discount - a.discount)[0] ?? null;
}

export function effectivePrice(offer, pageText) {
  const price = Number(offer.price.amount);
  const promo = bestPromo(pageText, price);
  return { price, promo, finalPrice: Math.round((price - (promo?.discount ?? 0)) * 100) / 100 };
}

const euros = (n) => Number(n).toLocaleString('es-ES', { style: 'currency', currency: 'EUR' });

export function alertText(o, { model, storage }) {
  const lines = [`📱 ${model} · ${storage}`, `💶 ${euros(o.finalPrice)}`];
  if (o.promo) lines.push(`🏷️ ${euros(o.price)} − código ${o.promo.code} (revisa sus condiciones)`);
  lines.push(`⭐ ${o.grade}`, '🔋 Batería nueva', `🎨 ${o.color}`, `📶 ${o.sim}`);
  if (o.offer.merchant?.company) lines.push(`🏪 ${o.offer.merchant.company}`);
  return lines.join('\n');
}

// The grade picker lists every grade's price for the variant it links to, so one page gives several series.
export function observations(gradeItems, variants, pageText, t, images = {}) {
  return gradeItems
    .filter((g) => g.price && variants.has(g.productId))
    .map((g) => {
      const price = Number(g.price.amount);
      const promo = bestPromo(pageText, price);
      const battery = g.parameters.specialOfferType?.value === NEW_BATTERY;
      const variant = variants.get(g.productId);
      return {
        t,
        ...variant,
        grade: g.label,
        battery,
        price,
        finalPrice: Math.round((price - (promo?.discount ?? 0)) * 100) / 100,
        code: promo?.code ?? null,
        url: productUrl(g.productId, `?l=${g.parameters.grade.value}${battery ? `&offerType=${NEW_BATTERY}` : ''}`),
        image: images[variant.color] ?? null,
      };
    });
}

export function isMatch(offer, finalPrice, { maxPrice, grades }) {
  return offer.offerType?.value === NEW_BATTERY && grades.includes(offer.grade?.value) && maxPrice != null && finalPrice < maxPrice;
}

const log = (...args) => console.log(new Date().toLocaleString('es-ES'), ...args);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class BlockedError extends Error {}

async function readPage(page, url) {
  const [min, max] = config.pageDelaySeconds;
  await sleep((min + Math.random() * (max - min)) * 1000);
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 12 && (await page.title()).startsWith('Un momento'); i++) await page.waitForTimeout(2500);
  const title = await page.title();
  if (/access denied|attention required|not available/i.test(title)) throw new BlockedError(title);
  await page.waitForFunction(() => document.querySelector('#__nuxt')?.__vue_app__?.$nuxt?.payload?.data, null, { timeout: 30000 });
  return page.evaluate(() => {
    const data = document.querySelector('#__nuxt').__vue_app__.$nuxt.payload.data;
    const pickers = data[Object.keys(data).find((k) => k.startsWith('pp-pickers'))];
    const selected = Object.fromEntries(pickers.pickerGroups.map((g) => [g.id, g.items.find((i) => i.selected)?.label]));
    const items = Object.fromEntries(
      pickers.pickerGroups.map((g) => [g.id, g.items.map((i) => ({ label: i.label, productId: i.productId, price: i.price, parameters: i.parameters }))]),
    );
    const productKey = Object.keys(data).find((k) => k.startsWith('pp-product-'));
    const product = data[productKey];
    return { productId: productKey?.slice('pp-product-'.length), title: product?.title ?? document.title, isOutOfStock: pickers.isOutOfStock, offer: pickers.selectedOffer, selected, items, image: product?.images?.[0]?.url ?? null, text: document.body.innerText };
  });
}

const productUrl = (productId, query = '') => `https://www.backmarket.es/es-es/p/gb/${productId}${query}`;
const batteryQuery = (grade) => `?l=${grade}&offerType=${NEW_BATTERY}`;

async function discoverVariants(page, target) {
  const seed = await readPage(page, target.seedUrl);
  // A model sold in a single storage, SIM or colour has no picker for it: the page itself is that option.
  // shortcut: without a storage picker the page is taken as target.storage unchecked, and the colour comes from a title like "iPhone 18 Pro 256GB - Negro - Libre"; read them from the product payload if that stops holding.
  const base = seed.items.storage ? await readPage(page, productUrl(seed.items.storage.find((i) => i.label === target.storage).productId)) : seed;
  const variants = new Map();
  const sims = base.items.dual_sim ?? [{ label: 'SIM única', productId: base.productId }];
  for (const sim of sims.filter((s) => !config.excludedSims.includes(s.label))) {
    const simPage = base.items.dual_sim ? await readPage(page, productUrl(sim.productId)) : base;
    const colors = simPage.items.color ?? [{ label: simPage.title?.split(' - ')[1] ?? 'Color único', productId: simPage.productId }];
    for (const color of colors.filter((c) => !target.excludedColors.includes(c.label))) {
      variants.set(color.productId, { model: target.model, color: color.label, sim: sim.label });
    }
  }
  return variants;
}

// One page per variant: the Excelente + new battery page also lists the other grades with new battery.
async function check(page, variants) {
  const offers = [];
  const pages = [];
  const images = {};
  for (const [productId, { model }] of variants) {
    const target = config.targets.find((t) => t.model === model);
    const url = productUrl(productId, batteryQuery(10));
    const { isOutOfStock, offer, selected, items, text, image } = await readPage(page, url);
    // Single-option models have no picker to read the selection from: fall back to what discovery found.
    selected.color ??= variants.get(productId).color;
    selected.dual_sim ??= variants.get(productId).sim;
    selected.storage ??= target.storage;
    pages.push({ gradeItems: items.grades, text, model });
    // Both models share colour names, so photos are kept per model.
    images[model] ??= {};
    if (image && selected.color) images[model][selected.color] ??= image;
    // The site can fall back to a sibling variant: keep only what it actually shows.
    const excluded = config.excludedSims.includes(selected.dual_sim) || target.excludedColors.includes(selected.color);
    if (isOutOfStock || !offer || selected.storage !== target.storage || excluded) continue;
    const variant = `${selected.color} · ${selected.dual_sim}`;
    const fields = { model, color: selected.color, sim: selected.dual_sim, image };
    offers.push({ ...fields, id: offer.offerId, url, offer, grade: selected.grades, label: `${selected.grades} · ${variant} · ${offer.offerType.name}` });
    const premium = items.grades.find((g) => g.parameters.grade.value === 9 && g.parameters.specialOfferType?.value === NEW_BATTERY);
    if (premium) {
      const premiumOffer = { grade: premium.parameters.grade, offerType: premium.parameters.specialOfferType, price: premium.price };
      const premiumUrl = productUrl(premium.productId, batteryQuery(9));
      const premiumFields = { ...(variants.get(premium.productId) ?? fields), image: null };
      const premiumLabel = `Prémium · ${premiumFields.color} · ${premiumFields.sim} · NEW_BATTERY`;
      offers.push({ ...premiumFields, id: `${premium.productId}-9`, url: premiumUrl, offer: premiumOffer, grade: 'Prémium', label: premiumLabel });
    }
  }
  // The promo banner is site-wide but not on every page when it is read, so every offer gets the codes of the whole check.
  const promoText = pages.map((p) => p.text).join('\n');
  for (const o of offers) o.text = promoText;
  const t = new Date().toISOString();
  const series = new Map();
  for (const p of pages) {
    for (const o of observations(p.gradeItems, variants, promoText, t, images[p.model])) series.set(`${o.model}|${o.color}|${o.sim}|${o.grade}|${o.battery}`, o);
  }
  for (const o of offers) o.image ??= images[o.model][o.color] ?? null;
  fs.appendFileSync(pricesFile, [...series.values()].map((o) => `${JSON.stringify(o)}\n`).join(''));
  return offers;
}

export function startServer() {
  http
    .createServer((req, res) => {
      const path = new URL(req.url, 'http://localhost').pathname;
      if (path === '/health') return res.end('ok');
      if (path === '/config.json') {
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({ models: config.targets.map(({ model, storage, maxPrice }) => ({ model, storage, maxPrice })), grades: config.grades, intervalMinutes: config.intervalMinutes }));
      }
      if (path === '/prices.jsonl') {
        res.setHeader('content-type', 'application/x-ndjson; charset=utf-8');
        // shortcut: the page downloads the whole history, fine for months of hourly checks; aggregate server-side if it grows past a few MB.
        if (!fs.existsSync(pricesFile)) return res.end('');
        return fs.createReadStream(pricesFile).pipe(res);
      }
      if (path === '/') {
        res.setHeader('content-type', 'text/html; charset=utf-8');
        return fs.createReadStream(webFile).pipe(res);
      }
      res.statusCode = 404;
      res.end('not found');
    })
    .listen(config.port, () => log(`Web on port ${config.port}`));
}

async function notify(message, url, image) {
  if (process.platform === 'darwin') {
    try {
      execFileSync('osascript', ['-e', `display notification ${JSON.stringify(message)} with title "Back Market monitor" sound name "Glass"`]);
    } catch (e) {
      log('macOS notification error:', e.message);
    }
  }
  const { token, chatId } = config.telegram;
  if (!token || !chatId) return;
  const send = (method, body) =>
    fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, ...body, ...(url && { reply_markup: { inline_keyboard: [[{ text: 'Abrir en Back Market', url }]] } }) }),
    }).catch((e) => ({ ok: false, statusText: e.message }));
  let res = image ? await send('sendPhoto', { photo: image, caption: message }) : null;
  if (!res?.ok) res = await send('sendMessage', { text: message });
  if (!res.ok) log('Telegram error:', res.status ?? '', res.statusText);
}

async function main() {
  const seen = fs.existsSync(seenFile) ? JSON.parse(fs.readFileSync(seenFile, 'utf8')) : {};
  const context = await chromium.launchPersistentContext(profileDir, {
    headless: false,
    channel: 'chrome',
    locale: 'es-ES',
    args: ['--disable-blink-features=AutomationControlled', '--window-position=-2400,-2400', '--window-size=1280,900', '--disable-dev-shm-usage'],
  });
  const page = context.pages()[0] ?? (await context.newPage());
  const targets = config.targets.map((t) => `${t.model} ${t.storage} ${t.maxPrice == null ? '(record only)' : `< ${t.maxPrice} € after promo codes`}`).join(', ');
  log(`Monitor started: ${targets}; grades ${config.grades}, new battery, every ${config.intervalMinutes} min`);
  if (!config.telegram.token) log('TELEGRAM_BOT_TOKEN not set: macOS notifications only');

  startServer();
  let variants = new Map();
  const discovered = new Set();
  let failures = 0;
  while (true) {
    try {
      // A model whose pages do not read is retried on the next check, without stopping the others.
      for (const target of config.targets.filter((t) => !discovered.has(t.model))) {
        try {
          for (const [id, v] of await discoverVariants(page, target)) variants.set(id, v);
          discovered.add(target.model);
        } catch (e) {
          if (e instanceof BlockedError) throw e;
          log(`${target.model}: variants not found, skipped in this check: ${e.message}`);
        }
      }
      if (!variants.size) throw new Error('no variants found for any model');
      const offers = await check(page, variants);
      if (failures >= 3) await notify(`✅ El monitor vuelve a funcionar tras ${failures} fallos.`);
      failures = 0;
      const priced = offers
        .filter((o) => o.offer.offerType?.value === NEW_BATTERY && config.grades.includes(o.offer.grade?.value))
        .map((o) => ({ ...o, ...effectivePrice(o.offer, o.text) }))
        .sort((a, b) => a.finalPrice - b.finalPrice);
      if (process.env.DEBUG) priced.forEach((o) => log(o.price, '→', o.finalPrice, o.promo?.code ?? '', o.label));
      log(`${offers.length} offers read.`);
      for (const target of config.targets) {
        const mine = priced.filter((o) => o.model === target.model);
        const cheapest = mine[0];
        log(`${target.model}: cheapest with new battery: ${cheapest ? `${cheapest.finalPrice} € (${cheapest.price} €${cheapest.promo ? ` − código ${cheapest.promo.code}` : ''}, ${cheapest.label})` : 'none'}`);
        for (const o of mine.filter((o) => isMatch(o.offer, o.finalPrice, { maxPrice: target.maxPrice, grades: config.grades }))) {
          if (seen[o.id] <= o.finalPrice) continue;
          seen[o.id] = o.finalPrice;
          fs.writeFileSync(seenFile, JSON.stringify(seen, null, 2));
          const promo = o.promo ? ` (${o.price} € con código ${o.promo.code}; revisa sus condiciones)` : '';
          log(`MATCH ${o.finalPrice} €${promo} · ${target.model} · ${o.label} · ${o.offer.merchant?.company ?? ''} · ${o.url}`);
          await notify(alertText(o, target), o.url, o.image);
        }
      }
    } catch (e) {
      failures++;
      variants = new Map();
      discovered.clear();
      log(`Check failed (${failures} in a row):`, e instanceof BlockedError ? `blocked by the site: ${e.message}` : e.message);
      if (failures === 3) await notify(`⚠️ El monitor de Back Market falla desde hace 3 intentos: ${e.message}`);
    }
    const backoff = Math.min(config.intervalMinutes * 2 ** failures, config.maxBackoffMinutes);
    await sleep(backoff * 60_000 * (Math.random() * 0.2 + 0.9));
  }
}

if (process.argv[1] === new URL(import.meta.url).pathname) main();
