'use strict';
// The price ticker's parsing. Canned responses only; nothing here talks to Yahoo or the EIA.
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../../lib/ticker');

test('symbols and named prices are recognized; junk is not', () => {
  assert.equal(T.instrument('SPY').yahoo, 'SPY');
  assert.equal(T.instrument('$aapl').id, 'AAPL');
  assert.equal(T.instrument('Gold').yahoo, 'GC=F');
  assert.equal(T.instrument('gas').eia, true);
  assert.equal(T.instrument('BRK.B').id, 'BRK.B');
  assert.equal(T.instrument('not a symbol!'), null);
  assert.deepEqual(T.DEFAULT, ['SPY', 'gold', 'gas']);
});

test('a Yahoo chart response gives the price and the change from the previous close', () => {
  const q = T.parseYahoo({ chart: { result: [{ meta: { regularMarketPrice: 728.32, chartPreviousClose: 716.7, regularMarketTime: 1795802400, currency: 'USD' } }] } });
  assert.equal(q.price, 728.32);
  assert.equal(Math.round(q.changePct * 100) / 100, 1.62);
  assert.equal(q.asOf, 1795802400000);
  assert.throws(() => T.parseYahoo({ chart: { result: null, error: { description: 'No data found, symbol may be delisted' } } }), /delisted/);
});

test('the EIA weekly table gives the latest pump price and the weekly change', () => {
  const html = "<td class='B6'>&nbsp;&nbsp;2026-Nov<td class='B5'>11/16&nbsp;<td class='B3'>3.805&nbsp;&nbsp;&nbsp;<td class='B5'>11/23&nbsp;<td class='B3'>3.642&nbsp;&nbsp;&nbsp;<td class='B5'>&nbsp;<td class='B3'>&nbsp;&nbsp;&nbsp;";
  const q = T.parseEia(html);
  assert.equal(q.price, 3.642);
  assert.equal(Math.round(q.change * 1000) / 1000, -0.163);
  assert.equal(new Date(q.asOf).toISOString().slice(0, 10), '2026-11-23');
  assert.equal(q.period, 'week');
  assert.throws(() => T.parseEia('<html>maintenance</html>'), /no weekly prices/);
});
