import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';

const config = {
  // storage is each model's smallest capacity; launchPrice is Apple's launch price in Spain for it.
  // idealPrice is only the starting alert threshold: once one is saved from the web, ideal.json rules.
  targets: [
    { model: 'iPhone 15 Pro', seedUrl: 'https://www.backmarket.es/es-es/p/iphone-15-pro', storage: '128 GB', launchPrice: 1219, idealPrice: Number(process.env.MAX_PRICE ?? 600), excludedColors: ['Titanio natural'] },
    { model: 'iPhone 16 Pro', seedUrl: 'https://www.backmarket.es/es-es/p/iphone-16-pro', storage: '128 GB', launchPrice: 1219, excludedColors: [] },
    { model: 'iPhone 17 Pro', seedUrl: 'https://www.backmarket.es/es-es/p/iphone-17-pro', storage: '256 GB', launchPrice: 1319, excludedColors: [] },
    { model: 'iPhone 18 Pro', seedUrl: 'https://www.backmarket.es/es-es/p/iphone-18-pro', storage: '256 GB', launchPrice: 1469, excludedColors: [] },
  ],
  // A model's ideal price applies to this grade with a new battery; other combinations need their own.
  targetGrade: 'Excelente',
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
const idealFile = `${dataDir}/ideal.json`;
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

const euros = (n) => Number(n).toLocaleString('es-ES', { style: 'currency', currency: 'EUR' });

export const seriesKey = (r) => `${r.model}|${r.color}|${r.sim}|${r.grade}|${r.battery}`;

// Ideal prices are keyed by model or by series; a series' own price wins over its model's.
export function idealFor(ideal, r) {
  return ideal[seriesKey(r)] ?? (r.grade === config.targetGrade && r.battery ? ideal[r.model] : null) ?? null;
}

// The web posts here: price null clears the key. Throws on anything that is not a known model or one of its series.
export function setIdeal(ideal, key, price) {
  const known = typeof key === 'string' && key.length < 200 && config.targets.some((t) => key === t.model || key.startsWith(`${t.model}|`));
  if (!known || !(price === null || (Number.isFinite(price) && price > 0 && price < 100000))) throw new Error('bad ideal price');
  const next = { ...ideal };
  if (price === null) delete next[key];
  else next[key] = price;
  return next;
}

const readIdeal = () =>
  fs.existsSync(idealFile) ? JSON.parse(fs.readFileSync(idealFile, 'utf8')) : Object.fromEntries(config.targets.filter((t) => t.idealPrice).map((t) => [t.model, t.idealPrice]));

export function alertText(r, storage, ideal) {
  const lines = [`📱 ${r.model} · ${storage}`, `💶 ${euros(r.finalPrice)}`];
  if (r.code) lines.push(`🏷️ ${euros(r.price)} − código ${r.code} (revisa sus condiciones)`);
  lines.push(`🎯 Precio ideal: ${euros(ideal)}`, `⭐ ${r.grade}`, `🔋 Batería ${r.battery ? 'nueva' : 'original'}`, `🎨 ${r.color}`, `📶 ${r.sim}`);
  return lines.join('\n');
}

// The grade picker lists every grade's price for the variant it links to, so one page gives several series.
export function observations(gradeItems, variants, pageText, t, images = {}) {
  // A page without the grade picker (seen when a variant has nothing on sale) gives no rows.
  return (gradeItems ?? [])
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

// One page per variant: the Excelente + new battery page also lists the other grades.
async function check(page, variants) {
  const pages = [];
  const images = {};
  for (const [productId, { model, color, sim }] of variants) {
    const { selected, items, text, image } = await readPage(page, productUrl(productId, batteryQuery(10)));
    if (!items.grades) log(`${model} · ${color} · ${sim}: page without grade picker, no prices from it`);
    pages.push({ gradeItems: items.grades, text, model });
    // Models share colour names, so photos are kept per model. The site can fall back to a sibling variant, and single-option models have no colour picker.
    images[model] ??= {};
    if (image) images[model][selected.color ?? color] ??= image;
  }
  // The promo banner is site-wide but not on every page when it is read, so every price gets the codes of the whole check.
  const promoText = pages.map((p) => p.text).join('\n');
  const t = new Date().toISOString();
  const series = new Map();
  for (const p of pages) {
    for (const o of observations(p.gradeItems, variants, promoText, t, images[p.model])) series.set(seriesKey(o), o);
  }
  const rows = [...series.values()];
  // Every page without prices means the site changed or is serving something else: fail so the backoff and the Telegram warning apply.
  if (!rows.length) throw new Error('no prices read from any page');
  fs.appendFileSync(pricesFile, rows.map((o) => `${JSON.stringify(o)}\n`).join(''));
  return rows;
}

export function startServer() {
  http
    .createServer((req, res) => {
      const path = new URL(req.url, 'http://localhost').pathname;
      if (path === '/health') return res.end('ok');
      if (path === '/config.json') {
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({ models: config.targets.map(({ model, storage, launchPrice }) => ({ model, storage, launchPrice })), grade: config.targetGrade, intervalMinutes: config.intervalMinutes }));
      }
      if (path === '/ideal.json' && req.method === 'GET') {
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify(readIdeal()));
      }
      if (path === '/ideal.json' && req.method === 'POST') {
        // A JSON content type makes browsers preflight cross-site requests, and no preflight is answered: other sites cannot write here.
        if (!req.headers['content-type']?.startsWith('application/json')) {
          res.statusCode = 415;
          return res.end('json only');
        }
        let body = '';
        req.on('data', (chunk) => {
          body += chunk;
          if (body.length > 1000) req.destroy();
        });
        req.on('end', () => {
          try {
            const { key, price } = JSON.parse(body);
            const ideal = setIdeal(readIdeal(), key, price);
            fs.writeFileSync(idealFile, JSON.stringify(ideal, null, 2));
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify(ideal));
          } catch {
            res.statusCode = 400;
            res.end('bad request');
          }
        });
        return;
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
  log(`Monitor started: ${config.targets.map((t) => `${t.model} ${t.storage}`).join(', ')}; alerts below the ideal prices after promo codes, every ${config.intervalMinutes} min`);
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
      const rows = await check(page, variants);
      if (failures >= 3) await notify(`✅ El monitor vuelve a funcionar tras ${failures} fallos.`);
      failures = 0;
      log(`${rows.length} prices read.`);
      for (const { model } of config.targets) {
        const cheapest = rows.filter((r) => r.model === model && r.grade === config.targetGrade && r.battery).sort((a, b) => a.finalPrice - b.finalPrice)[0];
        log(`${model}: cheapest ${config.targetGrade} with new battery: ${cheapest ? `${cheapest.finalPrice} € (${cheapest.color} · ${cheapest.sim})` : 'none'}`);
      }
      const ideal = readIdeal();
      for (const r of rows) {
        const limit = idealFor(ideal, r);
        if (limit == null || r.finalPrice >= limit || seen[seriesKey(r)] <= r.finalPrice) continue;
        seen[seriesKey(r)] = r.finalPrice;
        fs.writeFileSync(seenFile, JSON.stringify(seen, null, 2));
        log(`MATCH ${r.finalPrice} € < ${limit} € · ${seriesKey(r)} · ${r.url}`);
        await notify(alertText(r, config.targets.find((t) => t.model === r.model).storage, limit), r.url, r.image);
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
