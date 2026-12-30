import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bestPromo, alertText, observations, idealFor, setIdeal } from './monitor.mjs';

const row = { model: 'iPhone 15 Pro', color: 'Titanio blanco', sim: 'eSIM', grade: 'Excelente', battery: true };

test('a model ideal price covers only Excelente with new battery, and a series price wins', () => {
  const ideal = { 'iPhone 15 Pro': 600, 'iPhone 15 Pro|Titanio blanco|eSIM|Excelente|true': 580, 'iPhone 15 Pro|Titanio blanco|eSIM|Muy bueno|false': 450 };
  assert.equal(idealFor(ideal, row), 580);
  assert.equal(idealFor(ideal, { ...row, color: 'Titanio azul' }), 600);
  assert.equal(idealFor(ideal, { ...row, grade: 'Muy bueno', battery: false }), 450);
  assert.equal(idealFor(ideal, { ...row, battery: false }), null);
  assert.equal(idealFor(ideal, { ...row, model: 'iPhone 16 Pro' }), null);
});

test('setIdeal sets and clears known keys and rejects the rest', () => {
  assert.deepEqual(setIdeal({}, 'iPhone 16 Pro', 700), { 'iPhone 16 Pro': 700 });
  assert.deepEqual(setIdeal({ 'iPhone 16 Pro': 700 }, 'iPhone 16 Pro', null), {});
  assert.deepEqual(setIdeal({}, 'iPhone 16 Pro|Titanio negro|eSIM|Excelente|true', 650.5), { 'iPhone 16 Pro|Titanio negro|eSIM|Excelente|true': 650.5 });
  for (const [key, price] of [['Galaxy S25', 500], ['__proto__', 500], [42, 500], ['iPhone 16 Pro', '700'], ['iPhone 16 Pro', -1], ['iPhone 16 Pro', Infinity], ['iPhone 16 Pro', undefined]]) {
    assert.throws(() => setIdeal({}, key, price));
  }
});

test('reads percentage and fixed-amount promo codes and keeps the best one', () => {
  const banner = '5%* extra en iPhone 15-17 y Galaxy hasta el 20/12 - código REGALO5\nOtra cosa';
  assert.deepEqual(bestPromo(banner, 680), { code: 'REGALO5', discount: 34 });
  assert.equal(bestPromo(`${banner}\n40 € de descuento con el código AHORRA40`, 680).code, 'AHORRA40');
  assert.equal(bestPromo('Sin promociones hoy', 680), null);
});

test('alert text lists the deal one field per line', () => {
  const r = { ...row, price: 799, finalPrice: 759.05, code: 'REGALO5' };
  assert.equal(
    alertText(r, '128 GB', 780),
    [
      '📱 iPhone 15 Pro · 128 GB',
      '💶 759,05\u00a0€',
      '🏷️ 799,00\u00a0€ − código REGALO5 (revisa sus condiciones)',
      '🎯 Precio ideal: 780,00\u00a0€',
      '⭐ Excelente',
      '🔋 Batería nueva',
      '🎨 Titanio blanco',
      '📶 eSIM',
    ].join('\n'),
  );
  const plain = alertText({ ...r, code: null, battery: false }, '128 GB', 780);
  assert.ok(!plain.includes('🏷️') && plain.includes('🔋 Batería original'));
});

test('observations label each grade item by its own variant and skip unknown ones', () => {
  const variants = new Map([
    ['white', { model: 'iPhone 16 Pro', color: 'Titanio blanco', sim: 'eSIM' }],
    ['desert', { color: 'Titanio color desierto', sim: 'eSIM' }],
  ]);
  const grades = { Excelente: 10, Prémium: 9, Correcto: 12 };
  const item = (label, productId, offerType, amount) => ({ label, productId, price: { amount }, parameters: { grade: { value: grades[label] }, specialOfferType: { value: offerType } } });
  const rows = observations(
    [item('Excelente', 'white', 7, '799.00'), item('Prémium', 'desert', 0, '735.00'), item('Correcto', 'other-storage', 7, '700.00'), { label: 'Muy bueno', productId: 'white', price: null }],
    variants,
    '5% extra - código REGALO5',
    '2026-12-13T12:00:00.000Z',
    { 'Titanio blanco': 'https://img/white.jpg' },
  );
  assert.deepEqual(observations(undefined, variants, '', '2026-12-13T12:00:00.000Z'), []);
  assert.deepEqual(rows, [
    { t: '2026-12-13T12:00:00.000Z', model: 'iPhone 16 Pro', color: 'Titanio blanco', sim: 'eSIM', grade: 'Excelente', battery: true, price: 799, finalPrice: 759.05, code: 'REGALO5', url: 'https://www.backmarket.es/es-es/p/gb/white?l=10&offerType=7', image: 'https://img/white.jpg' },
    { t: '2026-12-13T12:00:00.000Z', color: 'Titanio color desierto', sim: 'eSIM', grade: 'Prémium', battery: false, price: 735, finalPrice: 698.25, code: 'REGALO5', url: 'https://www.backmarket.es/es-es/p/gb/desert?l=9', image: null },
  ]);
});
