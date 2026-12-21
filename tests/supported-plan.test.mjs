import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAlmsyDb, createMemoryBacking } from '../lib/db.js';
import {
  SUPPORTED_PLAN_PAYMENT_LINK,
  SUPPORTED_PLAN,
  SUPPORTED_TERMS,
  isPaymentLink,
  supportedPlanAction,
  talkToUsHref,
  renderSupportedPlanCard,
  renderSupportedPrompt,
  shouldShowSupportedPrompt,
  dismissSupportedPrompt,
  PROMPT_SETTING_KEY,
  nextPrice,
  YEARLY_INCREASE,
  INCREASE_TERM,
} from '../lib/supported-plan.js';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('supported plan: the live Stripe link pays online; with no link the button emails office@ with the plan in the subject', () => {
  assert.equal(SUPPORTED_PLAN_PAYMENT_LINK, 'https://buy.stripe.com/14AdRaf0J8dPdgx1PX1sQ06');
  assert.ok(isPaymentLink(SUPPORTED_PLAN_PAYMENT_LINK) && !/test_/.test(SUPPORTED_PLAN_PAYMENT_LINK), 'live-mode link');
  assert.equal(supportedPlanAction().kind, 'pay');
  assert.match(renderSupportedPlanCard(), /href="https:\/\/buy\.stripe\.com\/14AdRaf0J8dPdgx1PX1sQ06"/);
  assert.equal(SUPPORTED_PLAN.priceCad, 79);
  const act = supportedPlanAction('');
  assert.equal(act.kind, 'talk');
  assert.equal(act.label, 'Talk to us');
  assert.equal(act.href, 'mailto:office@sakredstudio.ca?subject=Almsy%20Desk%20for%20organizations%20-%20Supported%20plan');
  assert.equal(talkToUsHref(), act.href);
});

test('supported plan: only a Stripe Payment Link switches on paying online', () => {
  assert.ok(isPaymentLink('https://buy.stripe.com/aBc123'));
  for (const bad of ['', 'http://buy.stripe.com/x', 'https://buy.stripe.com.evil.io/x', 'javascript:alert(1)', 'https://example.com/pay', null]) {
    assert.equal(isPaymentLink(bad), false, String(bad));
  }
  const on = supportedPlanAction('https://buy.stripe.com/aBc123');
  assert.deepEqual(on, { kind: 'pay', href: 'https://buy.stripe.com/aBc123', label: 'Pay CA$79 by card' });
  const card = renderSupportedPlanCard('https://buy.stripe.com/aBc123');
  assert.match(card, /href="https:\/\/buy\.stripe\.com\/aBc123"/);
  assert.match(card, /Talk to us/, 'pilot charities can still email us when paying is on');
});

test('supported plan: card says it stays free, keeps the donor-data promise, shows price, tax and refund terms', () => {
  const card = renderSupportedPlanCard('');
  assert.match(card, /stays free and complete for small charities/);
  assert.match(card, /Donor data never leaves your device/);
  assert.match(card, /CA\$79 per year, per charity, \+ applicable tax/);
  assert.match(card, /first year free/);
  assert.match(card, /ask us/);
  assert.match(card, /setup call/);
  assert.match(card, /receipt season \(January and February\)/);
  assert.match(card, /current CRA rules/);
  assert.match(card, /Early fixes/);
  assert.match(card, /17899181 CANADA INC\., carrying on business as Sakred Studio/);
  assert.match(card, /refundable within 7 days/);
  assert.match(card, /No partial refunds/);
  assert.match(card, /runs to the end of the year you paid for/);
  assert.match(card, /not tax or legal advice/);
  assert.doesNotMatch(card, /buy\.stripe\.com/);
  assert.equal(SUPPORTED_TERMS.length, 4);
  assert.ok(card.includes('Prices rise by 4% at each yearly renewal, rounded to the nearest dollar. We email you at least 30 days before an increase, and you can cancel before it takes effect. A year without a rise is never made up later.'));
  assert.match(renderSupportedPrompt(), /Almsy Desk stays free/);
  assert.match(renderSupportedPrompt(), /No thanks/);
});

test('supported plan: no licence gate anywhere: nothing checks the plan to lock or unlock a feature', () => {
  const src = fs
    .readFileSync(path.join(appRoot, 'lib/supported-plan.js'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(src, /licen[cs]e\s*(key|check|valid)/i);
  assert.doesNotMatch(src, /\bfetch\(|XMLHttpRequest|sendBeacon/, 'no network calls');
  const app = fs.readFileSync(path.join(appRoot, 'app.js'), 'utf8');
  assert.doesNotMatch(app, /isSupported|hasSupportedPlan|supportedPlanActive/);
});

test('supported plan: a rise is 4% of what the customer pays now, rounded to the dollar: 79, 82, 85, 88 (D17 1d, review C3)', () => {
  // Each rise starts from the rounded price the customer pays today, as the term promises.
  assert.equal(nextPrice(79), 82);
  assert.equal(nextPrice(82), 85);
  assert.equal(nextPrice(85), 88, 'year 4 is 88; compounding from 79 without rounding gave 89, a 4.7% rise');
  let price = 79;
  const years = [price];
  for (let i = 0; i < 4; i++) years.push((price = nextPrice(price)));
  assert.deepEqual(years, [79, 82, 85, 88, 92]);
  for (let i = 1; i < years.length; i++) {
    assert.ok(Math.abs(years[i] - years[i - 1] * 1.04) <= 0.5, `the rise to ${years[i]} is 4% of ${years[i - 1]} to the nearest dollar`);
  }
  // A year without a rise is never made up later: the customer still at 79 goes to 82, not 85.
  assert.equal(nextPrice(79), 82);
  for (const bad of [0, -5, NaN, Infinity, '79', null, undefined]) {
    assert.throws(() => nextPrice(bad), /Bad price/);
  }
  assert.ok(SUPPORTED_TERMS.includes(INCREASE_TERM));
  assert.equal(YEARLY_INCREASE, 0.04);
});

test('supported plan: the price function is not used on any screen (D17 1d)', () => {
  const read = (rel) => fs.readFileSync(path.join(appRoot, rel), 'utf8');
  assert.doesNotMatch(read('app.js'), /nextPrice|priceForYear/);
  assert.doesNotMatch(read('index.html'), /nextPrice|priceForYear/);
  const lib = read('lib/supported-plan.js');
  assert.equal((lib.match(/nextPrice/g) || []).length, 1, 'only its own definition');
  assert.doesNotMatch(lib, /priceForYear/);
  assert.doesNotMatch(renderSupportedPlanCard(), /CA\$8[0-9]|CA\$9[0-9]/, 'the card shows the price of today only');
});

test('supported plan: the after-export prompt shows until closed once, and the close is remembered locally', async () => {
  const backing = createMemoryBacking();
  const db = createAlmsyDb({ backing });
  assert.equal(await shouldShowSupportedPrompt(db), true);
  await dismissSupportedPrompt(db, new Date('2026-11-16T12:00:00Z'));
  assert.deepEqual(await db.getSetting(PROMPT_SETTING_KEY, null), { dismissed: true, at: '2026-11-16' });
  const reloaded = createAlmsyDb({ backing });
  assert.equal(await shouldShowSupportedPrompt(reloaded), false, 'survives a reload');
  const broken = { getSetting: async () => { throw new Error('blocked'); } };
  assert.equal(await shouldShowSupportedPrompt(broken), false, 'never nags when storage fails');
});
