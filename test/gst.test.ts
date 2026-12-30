import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeName } from '../src/services/kyc.service.ts';
import { findTaxIdProblem } from '../src/utils/gst.ts';

const good = { gstin: '27AAPFU0939F1ZV', pan: 'AAPFU0939F', state: 'Maharashtra' };

test('accepts a well-formed GSTIN', () => assert.equal(findTaxIdProblem(good), null));
test('rejects a wrong check digit', () => assert.match(findTaxIdProblem({ ...good, gstin: '27AAPFU0939F1ZA' })!, /not valid/));
test('rejects a PAN that differs from the GSTIN', () => assert.match(findTaxIdProblem({ ...good, pan: 'AAPFU0938F' })!, /does not match/));
test('rejects the wrong state', () => assert.match(findTaxIdProblem({ ...good, state: 'Goa' })!, /Maharashtra/));
test('rejects empty or badly formed numbers', () => {
  assert.match(findTaxIdProblem({ ...good, gstin: '' })!, /15 characters/);
  assert.match(findTaxIdProblem({ ...good, pan: '123' })!, /PAN must/);
});
test('company names compare fairly', () => {
  assert.equal(normalizeName('M/s Tata Steel Pvt. Ltd.'), normalizeName('TATA STEEL PRIVATE LIMITED'));
  assert.equal(normalizeName('A.B. Traders & Co'), normalizeName('AB TRADERS AND COMPANY'));
  assert.notEqual(normalizeName('Tata Steel Limited'), normalizeName('Tata Motors Limited'));
});
