import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanCrId, isValidCrId } from './crId.js';

test('CR ID format: CR-YYYY- followed by 3 or more digits', () => {
  for (const good of ['CR-2026-011', 'CR-2026-999', 'CR-2026-1000', 'CR-1999-123456']) assert.ok(isValidCrId(good), good);
  for (const bad of ['', 'CR-2026-11', 'CR-26-011', 'CR2026011', 'CR-2026-01a', 'XX-2026-011', 'CR-2026-011-2', 'cr-2026-011']) {
    assert.ok(!isValidCrId(bad), bad);
  }
});

test('CR ID clean-up: lower case and spaces are accepted and saved as upper case', () => {
  assert.equal(cleanCrId('cr-2026-011 '), 'CR-2026-011');
  assert.equal(cleanCrId('  Cr - 2026 - 011'), 'CR-2026-011');
  assert.equal(cleanCrId(undefined), '');
  assert.ok(isValidCrId(cleanCrId(' cr-2026-1000\t')));
});
