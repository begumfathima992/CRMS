// Unit tests for PDF form import. No database needed.
// Fixtures are built by scripts/build-pdf-fixtures.js (fictional data only).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';
import { analysePdf, NO_FIELDS_MESSAGE, normaliseCaseId, CASE_ID_PATTERN } from './importPdf.js';
import { parseUkDate, findUkDate } from './dates.js';
import { FORM_VERSIONS } from './formMappings.js';
import { buildBlankForm } from './blankForm.js';

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'fixtures', 'pdf');
const load = async (name) => analysePdf(await fs.readFile(path.join(fixtures, name)));

test('UK dates: DD/MM/YYYY, DD-MM-YYYY, D/M/YY and friends', () => {
  assert.equal(parseUkDate('04/05/2026'), '2026-05-04');
  assert.equal(parseUkDate('04-05-2026'), '2026-05-04');
  assert.equal(parseUkDate('4/5/26'), '2026-05-04');
  assert.equal(parseUkDate(' 4.5.2026 '), '2026-05-04');
  assert.equal(parseUkDate('2026-05-04'), '2026-05-04');
  assert.equal(parseUkDate('4 May 2026'), '2026-05-04');
  assert.equal(parseUkDate('31/02/2026'), null);
  assert.equal(parseUkDate('13/13/2026'), null);
  assert.equal(parseUkDate('next week'), null);
  assert.equal(parseUkDate(''), null);
  // Two-digit years: dates of birth never land in the future.
  assert.equal(parseUkDate('5/3/85', { past: true }), '1985-03-05');
  assert.equal(parseUkDate('5/3/05', { past: true }), '2005-03-05');
  assert.deepEqual(findUkDate('03/11/2026 v2'), { iso: '2026-11-03', match: '03/11/2026', rest: 'v2' });
  assert.equal(findUkDate('v3').iso, null);
});

test('case IDs are normalised and checked against CR-YYYY-NNN', () => {
  assert.equal(normaliseCaseId(' cr–2026–011 '), 'CR-2026-011');
  assert.ok(CASE_ID_PATTERN.test('CR-2026-011'));
  assert.ok(!CASE_ID_PATTERN.test('CR-26-11'));
  assert.ok(!CASE_ID_PATTERN.test('Case 11'));
  assert.ok(CASE_ID_PATTERN.test('CR-2026-1000'));
  assert.ok(!CASE_ID_PATTERN.test('CR-2026-0171'));
});

test('mapping B covers exactly the 80 fields of CR_Form.pdf', () => {
  const b = FORM_VERSIONS.find((version) => version.id === 'B');
  const entry = (n) => ['date', 'worker', 'mins', 'method', 'service', 'action', 'result', 'value', 'ev', 'follow'].map((col) => `e${n}_${col}`);
  const expected = [
    'Case_ID', 'full_name', 'preferred_name', 'dob', 'age_band', 'address', 'postcode', 'address_status_no_fixed',
    'address_status_not_given', 'telephone', 'email', 'language', 'access', 'Contact_arrangement', 'safe_method_call',
    'safe_method_text', 'safe_method_email', 'safe_method_voice', 'safe_method_post', 'safe_method_in_person',
    'contact_conditions', 'open_date', 'intake_worker', 'privacy_notice', 'case_project', 'case_area', 'situation_abuse',
    'situation_refugee', 'situation_housing', 'situation_disabled', 'situation_youth', 'situation_parent', 'situation_other',
    'situation_undisclosed', 'other_context', 'referral_source', 'starting_point', 'desired_change', 'action_plan',
    'plan_owner', 'plan_due', 'safeguard_ref', 'safeguard_when', ...entry(1), ...entry(2), 'review_date', 'reviewer',
    'Outcome_status', 'change', 'participant_voice', 'source_person', 'source_observed', 'source_record', 'source_partner',
    'source_document', 'source_pending', 'evidence_index', 'remaining', 'next_review', 'case_status', 'sign_worker', 'sign_date',
  ];
  assert.equal(expected.length, 80);
  assert.deepEqual(Object.keys(b.fields).sort(), expected.sort());
});

test('mapping C (8×5 layout) covers exactly the 104 fields of CR_Form_Short.pdf', () => {
  const c = FORM_VERSIONS.find((version) => version.layout === '8 support-log rows × 5 columns');
  assert.equal(Object.keys(c.fields).length, 104);
});

test('mapping A covers every field the CRMS blank form generates', async () => {
  const a = FORM_VERSIONS.find((version) => version.id === 'A');
  const pdf = await buildBlankForm();
  const generated = pdf.getForm().getFields().map((field) => field.getName());
  assert.deepEqual(generated.filter((name) => !Object.hasOwn(a.fields, name)), []);
});

test('version A: the CRMS-generated form', async () => {
  const result = await load('version-a.pdf');
  assert.equal(result.status, 'ok');
  assert.equal(result.version.id, 'A');
  assert.equal(result.caseIdFromPdf, 'CR-2031-009');
  assert.equal(result.case.name, 'Jo');
  assert.equal(result.case.noFixedAddress, true);
  assert.equal(result.case.firstContactDate, '2026-11-03');
  assert.equal(result.case.privacyNoticeDate, '2026-11-03');
  assert.deepEqual(result.case.safeMethods, ['phone', 'text']);
  // An unknown safe method is kept as text, not dropped.
  assert.match(result.case.safeNotes, /carrier pigeon/);
  assert.deepEqual(result.case.circumstances, ['refugee / asylum', 'single parent']);
  assert.equal(result.outcome.result, 'partly met');
  assert.equal(result.supportLogs.length, 1);
  assert.equal(result.supportLogs[0].type, 'food');
  assert.match(result.supportLogs[0].notes, /Food bank parcel/);
  assert.equal(result.case.alertedWhen, undefined);
  assert.ok(result.warnings.some((warning) => warning.includes('"yesterday"')));
});

test('version B: the original 4-page form', async () => {
  const result = await load('version-b.pdf');
  assert.equal(result.status, 'ok');
  assert.equal(result.version.id, 'B');
  assert.equal(result.matchedCount, 80);
  assert.equal(result.caseIdFromPdf, 'CR-2031-007');
  // preferred_name wins over full_name
  assert.equal(result.case.name, 'Sam');
  assert.ok(result.warnings.some((warning) => warning.includes('preferred name')));
  assert.equal(result.case.dateOfBirthOrAgeBand, '04/05/1990');
  assert.equal(result.case.languageAccessNeeds, 'Language: Arabic; Access needs: Large print');
  assert.equal(result.case.contactArrangement, 'person will contact us');
  assert.deepEqual(result.case.safeMethods, ['phone', 'text']);
  assert.equal(result.case.firstContactDate, '2026-11-03'); // typed 3-11-2026
  assert.equal(result.case.reviewDate, '2026-12-01'); // typed 1/12/26
  assert.equal(result.case.privacyNoticeDate, '2026-11-03');
  assert.equal(result.case.privacyNoticeVersion, 'v2');
  assert.equal(result.case.alertedWhen, '2026-11-05');
  assert.equal(result.case.status, 'referred');
  assert.deepEqual(result.case.circumstances, ['refugee / asylum', 'single parent']);
  assert.equal(result.outcome.result, 'partly met');
  assert.deepEqual(result.outcome.evidence, ["person's account", 'delivery record']);
  // 31/02/2026 is not a date: left empty, with a warning
  assert.equal(result.outcome.reviewDate, undefined);
  assert.ok(result.warnings.some((warning) => warning.includes('31/02/2026')));
  // e2 is empty and skipped; e1's extra columns go into notes
  assert.equal(result.supportLogs.length, 1);
  const [entry] = result.supportLogs;
  assert.deepEqual({ ...entry, notes: undefined }, {
    row: 1, contactDate: '2026-11-04', type: 'food', description: 'Food parcel x2', result: 'received', notes: undefined,
  });
  for (const text of ['Minutes: 45', 'Value (£): 30', 'How: In person', 'Staff: Test Worker', 'Evidence: Receipt R-12', 'Next action: Check in 2 weeks']) {
    assert.ok(entry.notes.includes(text), `notes should include ${text}`);
  }
  assert.deepEqual(result.skippedFields.map((field) => field.name), ['office_use_only']);
});

test('version C: the 2-page short form, 8×5 support log layout', async () => {
  const result = await load('version-c-5col.pdf');
  assert.equal(result.status, 'ok');
  assert.equal(result.version.id, 'C');
  assert.equal(result.version.layout, '8 support-log rows × 5 columns');
  assert.equal(result.caseIdFromPdf, 'CR-2031-008'); // typed in lower case
  assert.equal(result.case.dateOfBirthOrAgeBand, '25-34'); // an age band, not a date
  assert.equal(result.case.firstContactDate, '2026-11-07'); // typed 7/11/26
  assert.equal(result.case.reviewDate, '2026-11-20'); // typed 20.11.2026
  assert.equal(result.case.contactArrangement, 'person will contact us');
  assert.equal(result.case.privacyNoticeVersion, 'v3');
  assert.equal(result.outcome.result, undefined); // two outcome boxes ticked
  assert.ok(result.warnings.some((warning) => warning.includes('more than one box')));
  assert.equal(result.case.nextContactOrClosureDate, undefined);
  assert.ok(result.warnings.some((warning) => warning.includes('"next week"')));
  assert.deepEqual(result.supportLogs.map((entry) => entry.row), [1, 3]);
  assert.equal(result.supportLogs[0].type, 'class');
  assert.equal(result.supportLogs[0].result, 'attended');
  assert.equal(result.supportLogs[1].contactDate, '');
  assert.ok(result.warnings.some((warning) => warning.includes('row 3 has no date')));
});

test('version C: the 2-page short form, 6×8 support log layout', async () => {
  const result = await load('version-c-8col.pdf');
  assert.equal(result.version.id, 'C');
  assert.equal(result.version.layout, '6 support-log rows × 8 columns');
  assert.equal(result.matchedCount, 112);
  assert.equal(result.supportLogs.length, 1);
  const [entry] = result.supportLogs;
  assert.equal(entry.contactDate, '2026-11-05');
  assert.equal(entry.type, 'travel');
  assert.equal(entry.result, 'referral made');
  for (const text of ['Minutes: 30', 'Value (£): 12.50', 'Evidence: REF-9', 'How / type on form: Phone / travel']) {
    assert.ok(entry.notes.includes(text), `notes should include ${text}`);
  }
  assert.ok(result.warnings.some((warning) => warning.includes('different case IDs')));
});

test('a flattened PDF has no fields and gets the scanned-form message', async () => {
  const result = await load('flattened.pdf');
  assert.equal(result.status, 'no_fields');
  assert.equal(result.fieldCount, 0);
  assert.equal(result.message, NO_FIELDS_MESSAGE);
});

test('a PDF with unrelated fields is reported as unrecognised, with its field names', async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  for (const [i, name] of ['Volunteer name', 'Volunteer role', 'Date of issue'].entries()) {
    pdf.getForm().createTextField(name).addToPage(page, { x: 20, y: 700 - i * 30, width: 200, height: 14 });
  }
  const result = await analysePdf(await pdf.save());
  assert.equal(result.status, 'unrecognised');
  assert.deepEqual(result.fieldNames, ['Volunteer name', 'Volunteer role', 'Date of issue']);
});

test('a PDF with only some known fields imports what matches and lists the rest', async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  const form = pdf.getForm();
  const values = { name: 'Kim', postcode: 'ZZ9 9ZZ', first_contact: '01/11/2026', goal: 'Bus fare', extra_box: 'x', notes2: 'y' };
  Object.entries(values).forEach(([name, value], i) => {
    const field = form.createTextField(name);
    field.addToPage(page, { x: 20, y: 700 - i * 30, width: 200, height: 14 });
    field.setText(value);
  });
  const result = await analysePdf(await pdf.save());
  assert.equal(result.status, 'ok');
  assert.equal(result.version.id, 'C');
  assert.equal(result.case.name, 'Kim');
  assert.equal(result.case.firstContactDate, '2026-11-01');
  assert.deepEqual(result.skippedFields.map((field) => field.name).sort(), ['extra_box', 'notes2']);
});

test('a file that is not a valid PDF is reported as unreadable', async () => {
  const result = await analysePdf(Buffer.from('%PDF-1.4\nnot really a pdf'));
  assert.ok(['unreadable', 'no_fields'].includes(result.status));
});
