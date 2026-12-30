import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isMatch, bestPromo, effectivePrice, alertText, observations } from './monitor.mjs';

const criteria = { maxPrice: 650, grades: [10, 9] };
const offer = (grade, offerType, amount) => ({ grade: { value: grade }, offerType: { value: offerType }, price: { amount } });

test('matches Excelente or Prémium with new battery under the limit', () => {
  assert.ok(isMatch(offer(10, 7, '700.00'), 649.99, criteria));
  assert.ok(isMatch(offer(9, 7, '600.00'), 600, criteria));
});

test('rejects wrong grade, no new battery or price at the limit', () => {
  assert.ok(!isMatch(offer(11, 7, '500.00'), 500, criteria));
  assert.ok(!isMatch(offer(10, 0, '500.00'), 500, criteria));
  assert.ok(!isMatch(offer(10, 7, '650.00'), 650, criteria));
  assert.ok(!isMatch(offer(10, 7, '1.00'), 1, { ...criteria, maxPrice: null }));
});

test('reads percentage and fixed-amount promo codes and keeps the best one', () => {
  const banner = '5%* extra en iPhone 15-17 y Galaxy hasta el 20/12 - código REGALO5\nOtra cosa';
  assert.deepEqual(bestPromo(banner, 680), { code: 'REGALO5', discount: 34 });
  assert.equal(bestPromo(`${banner}\n40 € de descuento con el código AHORRA40`, 680).code, 'AHORRA40');
  assert.equal(bestPromo('Sin promociones hoy', 680), null);
});

test('effective price subtracts the best promo', () => {
  const page = '5%* extra en iPhone 15-17 y Galaxy hasta el 20/12 - código REGALO5';
  assert.equal(effectivePrice(offer(10, 7, '684.00'), page).finalPrice, 649.8);
  assert.equal(effectivePrice(offer(10, 7, '684.00'), '').finalPrice, 684);
});

test('alert text lists the deal one field per line', () => {
  const o = {
    price: 799,
    finalPrice: 759.05,
    promo: { code: 'REGALO5' },
    grade: 'Excelente',
    color: 'Titanio blanco',
    sim: 'eSIM',
    offer: { merchant: { company: 'Pheonix' } },
  };
  assert.equal(
    alertText(o, { model: 'iPhone 15 Pro', storage: '128 GB' }),
    [
      '📱 iPhone 15 Pro · 128 GB',
      '💶 759,05\u00a0€',
      '🏷️ 799,00\u00a0€ − código REGALO5 (revisa sus condiciones)',
      '⭐ Excelente',
      '🔋 Batería nueva',
      '🎨 Titanio blanco',
      '📶 eSIM',
      '🏪 Pheonix',
    ].join('\n'),
  );
  assert.ok(!alertText({ ...o, promo: null, offer: {} }, { model: 'iPhone 15 Pro', storage: '128 GB' }).includes('🏷️'));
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
  assert.deepEqual(rows, [
    { t: '2026-12-13T12:00:00.000Z', model: 'iPhone 16 Pro', color: 'Titanio blanco', sim: 'eSIM', grade: 'Excelente', battery: true, price: 799, finalPrice: 759.05, code: 'REGALO5', url: 'https://www.backmarket.es/es-es/p/gb/white?l=10&offerType=7', image: 'https://img/white.jpg' },
    { t: '2026-12-13T12:00:00.000Z', color: 'Titanio color desierto', sim: 'eSIM', grade: 'Prémium', battery: false, price: 735, finalPrice: 698.25, code: 'REGALO5', url: 'https://www.backmarket.es/es-es/p/gb/desert?l=9', image: null },
  ]);
});
