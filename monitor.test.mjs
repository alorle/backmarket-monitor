import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isMatch, bestPromo, effectivePrice, alertText } from './monitor.mjs';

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
    alertText(o, '128 GB'),
    [
      '📱 iPhone 16 Pro · 128 GB',
      '💶 759,05\u00a0€',
      '🏷️ 799,00\u00a0€ − código REGALO5 (revisa sus condiciones)',
      '⭐ Excelente',
      '🔋 Batería nueva',
      '🎨 Titanio blanco',
      '📶 eSIM',
      '🏪 Pheonix',
    ].join('\n'),
  );
  assert.ok(!alertText({ ...o, promo: null, offer: {} }, '128 GB').includes('🏷️'));
});
