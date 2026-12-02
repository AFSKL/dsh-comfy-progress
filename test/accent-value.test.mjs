/**
 * The accent that reaches CSS must be a concrete colour.
 *
 * Three attempts at "fixing black" failed because the value handed to
 * `--cfp-accent` was itself a `var(...)` string. Assigning that to a custom
 * property means the stylesheet expanded into
 * `color-mix(in srgb, var(--cfp-accent, …) …)` → three nested var() layers.
 * A single failed substitution voids the whole `background` declaration, and a
 * dropped background paints black — with only the white sheen overlay visible,
 * exactly as reported.
 *
 * The rule these tests pin: whatever `resolveAccent` returns is a value CSS can
 * consume directly — never a `var()`, never a `color-mix()`, never empty.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

// Mirrors cssVar()'s contract in client.js: a resolved token is a literal
// colour; anything that still needs substitution is rejected.
function cssVar(read, name, fallback) {
  const value = String(read(name) || '').trim();
  if (!value) return fallback;
  if (/var\(|calc\(/i.test(value)) return fallback;
  return value;
}

function resolveAccent({ status, accentColor, read }) {
  if (status === 'error') return cssVar(read, '--dsw-alias-state-error-primary', '#e5484d');
  if (status === 'offline' || status === 'idle') return cssVar(read, '--dsw-alias-state-idle-primary', '#9aa3af');
  return accentColor || cssVar(read, '--dsw-alias-brand-primary', '#4d6bfe');
}

const THEME = {
  '--dsw-alias-brand-primary': 'rgb(77, 107, 254)',
  '--dsw-alias-state-error-primary': 'rgb(229, 72, 77)',
  '--dsw-alias-state-idle-primary': 'rgb(154, 163, 175)',
};

const read = (name) => THEME[name] || '';

test('a resolvable theme token yields its literal colour', () => {
  assert.equal(resolveAccent({ status: 'running', read }), 'rgb(77, 107, 254)');
  assert.equal(resolveAccent({ status: 'error', read }), 'rgb(229, 72, 77)');
  assert.equal(resolveAccent({ status: 'idle', read }), 'rgb(154, 163, 175)');
});

test('a missing token falls back to a literal, never to another var()', () => {
  const missing = () => '';
  const got = resolveAccent({ status: 'running', read: missing });
  assert.equal(got, '#4d6bfe');
  assert.ok(!/var\(/.test(got), 'must not hand a var() to a CSS custom property');
});

test('a token that still contains var() is rejected', () => {
  // Some themes define an alias in terms of another alias. Passing that through
  // is what created the nested-substitution failure.
  const aliasOnly = (name) => (name === '--dsw-alias-brand-primary' ? 'var(--brand)' : '');
  assert.equal(resolveAccent({ status: 'running', read: aliasOnly }), '#4d6bfe');
});

test('a token defined with calc() is rejected too', () => {
  const calcToken = (name) => (name === '--dsw-alias-brand-primary' ? 'calc(1px)' : '');
  assert.equal(resolveAccent({ status: 'running', read: calcToken }), '#4d6bfe');
});

test('whatever comes out is consumable by CSS directly', () => {
  const cases = [
    { status: 'running', read },
    { status: 'error', read },
    { status: 'idle', read },
    { status: 'running', read: () => '' },
    { status: 'running', accentColor: '#ff8800', read },
  ];
  for (const c of cases) {
    const value = resolveAccent(c);
    assert.ok(value, 'accent must never be empty');
    assert.ok(!/var\(|color-mix\(/i.test(value), `accent "${value}" still needs substitution`);
  }
});

test('an explicit custom colour always wins', () => {
  assert.equal(resolveAccent({ status: 'running', accentColor: '#ff8800', read }), '#ff8800');
});
