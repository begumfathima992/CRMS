// Builds the PDF fixtures used by src/pdf/importPdf.test.js. All values are fictional.
// Field names, field types and radio options match the real forms:
//   A  the CRMS-generated form (built with the real generator)
//   B  CR_Form.pdf, 80 fields
//   C  CR_Form_Short.pdf in both layouts: 104 fields (8×5 log) and 112 fields (6×8 log)
// plus a flattened copy of A, which has no fields at all.
// Run: node scripts/build-pdf-fixtures.js
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { buildBlankForm } from '../src/pdf/blankForm.js';

const outDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'pdf');

/** Lays fields out top to bottom, adding pages as needed. spec: [name, type, value, options?] */
async function buildForm(specs) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const form = pdf.getForm();
  let page;
  let y = 0;
  for (const [name, type, value, options] of specs) {
    if (y < 60) {
      page = pdf.addPage([612, 792]);
      page.drawText('Fictional test fixture', { x: 40, y: 770, size: 8, font });
      y = 740;
    }
    page.drawText(name, { x: 40, y: y + 3, size: 7, font });
    if (type === 'text') {
      const field = form.createTextField(name);
      field.addToPage(page, { x: 200, y, width: 360, height: 12 });
      if (value) field.setText(value);
    } else if (type === 'check') {
      const field = form.createCheckBox(name);
      field.addToPage(page, { x: 200, y, width: 10, height: 10 });
      if (value) field.check();
    } else if (type === 'radio') {
      const field = form.createRadioGroup(name);
      options.forEach((option, i) => field.addOptionToPage(option, page, { x: 200 + i * 40, y, width: 10, height: 10 }));
      if (value) field.select(value);
    }
    y -= 16;
  }
  return pdf;
}

const t = (name, value = '') => [name, 'text', value];
const c = (name, value = false) => [name, 'check', value];

function versionB() {
  const entry = (n, values) => ['date', 'worker', 'mins', 'method', 'service', 'action', 'result', 'value', 'ev', 'follow']
    .map((col) => t(`e${n}_${col}`, values?.[col] ?? ''));
  return [
    t('Case_ID', 'CR-2031-007'), t('full_name', 'Samira Example'), t('preferred_name', 'Sam'),
    t('dob', '04/05/1990'), t('age_band'), t('address', '1 Example Street'), t('postcode', 'ZZ1 1ZZ'),
    c('address_status_no_fixed'), c('address_status_not_given'), t('telephone', '07000 000000'), t('email', 'sam@example.test'),
    t('language', 'Arabic'), t('access', 'Large print'),
    ['Contact_arrangement', 'radio', 'person_calls', ['agreed', 'person_calls', 'unknown']],
    c('safe_method_call', true), c('safe_method_text', true), c('safe_method_email'), c('safe_method_voice'),
    c('safe_method_post'), c('safe_method_in_person'),
    t('contact_conditions', 'Weekdays after 10am. Do not say Community Rise.'),
    t('open_date', '3-11-2026'), t('intake_worker', 'Test Worker'), t('privacy_notice', '03/11/2026 v2'),
    t('case_project', 'Food Support'), t('case_area', 'Northside'),
    c('situation_abuse'), c('situation_refugee', true), c('situation_housing'), c('situation_disabled'),
    c('situation_youth'), c('situation_parent', true), c('situation_other'), c('situation_undisclosed'),
    t('other_context'), t('referral_source', 'Library'), t('starting_point', 'Short of food this month'),
    t('desired_change', 'Regular food parcels'), t('action_plan', 'Refer to food bank'), t('plan_owner', 'Test Worker'),
    t('plan_due', '1/12/26'), t('safeguard_ref'), t('safeguard_when', 'Duty lead 05/11/2026 14:00'),
    ...entry(1, { date: '04/11/2026', worker: 'Test Worker', mins: '45', method: 'In person', service: 'Food',
      action: 'Food parcel x2', result: 'Received', value: '30', ev: 'Receipt R-12', follow: 'Check in 2 weeks' }),
    ...entry(2),
    t('review_date', '31/02/2026'), t('reviewer', 'Test Worker'),
    ['Outcome_status', 'radio', 'partly', ['met', 'partly', 'unmet', 'too_early', 'unknown', 'other']],
    t('change', 'Eating regularly'), t('participant_voice', 'It helped'),
    c('source_person', true), c('source_observed'), c('source_record', true), c('source_partner'), c('source_document'), c('source_pending'),
    t('evidence_index', 'Receipt R-12'), t('remaining', 'Housing advice'), t('next_review', '15/12/2026'),
    t('case_status', 'Referred'), t('sign_worker', 'Test Worker'), t('sign_date', '05/11/2026'),
    // Not part of the form: must be listed as skipped.
    t('office_use_only', 'x'),
  ];
}

function versionCCommon({ caseIdP2 = 'CR-2031-008' } = {}) {
  return [
    t('case_id_p1', 'cr-2031-008'), t('name', 'Alex'), t('dob_age', '25-34'), t('language', 'English'),
    t('address'), t('postcode', 'ZZ2 2ZZ'), t('phone', '07000 000001'), t('email'),
    t('first_contact', '7/11/26'), t('staff_first', 'Test Worker'),
    c('contact_arr_0'), c('contact_arr_1'), c('contact_arr_2', true), c('contact_arr_3'),
    c('safe_method_0'), c('safe_method_1', true), c('safe_method_2'), c('safe_method_3'), c('safe_method_4'), c('safe_method_5'),
    t('safe_notes', 'Text only'), t('privacy', 'v3'), t('project', 'Employment'), t('area', 'Eastside'),
    c('circ_0'), c('circ_1', true), c('circ_2'), c('circ_3'), c('circ_4'), c('circ_5'), c('circ_6'), c('circ_7'),
    t('circ_other'), t('referred_by', 'Job centre'), t('now', 'Looking for work'), t('goal', 'Get a job'),
    t('next_steps', 'CV workshop'), t('next_who', 'Alex'), t('next_date', '20.11.2026'), t('sg_ref'), t('sg_alerted'),
    t('case_id_p2', caseIdP2),
  ];
}

function versionCTail() {
  return [
    t('rev_date', '01/12/2026'), t('rev_staff', 'Test Worker'),
    c('outcome_0', true), c('outcome_1', true), c('outcome_2'), c('outcome_3'), c('outcome_4'), c('outcome_5'),
    t('changed', 'Has a CV'), t('feedback'),
    c('evidence_0'), c('evidence_1', true), c('evidence_2'), c('evidence_3'), c('evidence_4'), c('evidence_5'),
    t('evidence_ref'), t('followup'), t('next_contact', 'next week'), t('status', 'open'), t('signed', 'Test Worker'), t('completed'),
  ];
}

function logGrid(rows, columns, filled) {
  const specs = [];
  for (let r = 1; r <= rows; r++) for (let col = 0; col < columns; col++) specs.push(t(`log${r}_c${col}`, filled[r]?.[col] ?? ''));
  return specs;
}

async function versionA() {
  const pdf = await buildBlankForm({ caseId: 'CR-2031-009' });
  const form = pdf.getForm();
  const values = {
    name: 'Jo', dateOfBirthOrAgeBand: '18-24', languageAccessNeeds: 'BSL interpreter', noFixedAddress: 'yes',
    postcode: 'ZZ3 3ZZ', firstContactDate: '03/11/2026', workerName: 'Test Worker', contactArrangement: 'Contact as agreed',
    safeMethods: 'phone, text, carrier pigeon', privacyNoticeDate: '3/11/26', circumstances: 'Refugee, single parent',
    goal: 'Warm coat', supportDate: '04-11-2026', supportType: 'Food bank parcel', supportDescription: 'Parcel',
    supportResult: 'received', outcome: 'Partly met', evidence: "person's account, delivery record", status: 'closed',
    completedDate: '2026-11-30', alertedWhen: 'yesterday',
  };
  for (const [name, value] of Object.entries(values)) form.getTextField(name).setText(value);
  return pdf;
}

await fs.mkdir(outDir, { recursive: true });
const save = async (name, pdf) => fs.writeFile(path.join(outDir, name), await pdf.save());

await save('version-a.pdf', await versionA());
await save('version-b.pdf', await buildForm(versionB()));
await save('version-c-5col.pdf', await buildForm([
  ...versionCCommon(),
  ...logGrid(8, 5, {
    1: ['04/11/2026', 'Test Worker', 'Class', 'CV workshop', 'Attended'],
    3: ['', 'Test Worker', 'Advice', 'Interview tips', ''],
  }),
  ...versionCTail(),
]));
await save('version-c-8col.pdf', await buildForm([
  ...versionCCommon({ caseIdP2: 'CR-2031-018' }),
  ...logGrid(6, 8, {
    2: ['5/11/26', 'Test Worker', '30', 'Phone / travel', 'Bus pass', '12.50', 'Referral made', 'REF-9'],
  }),
  ...versionCTail(),
]));
const flat = await versionA();
flat.getForm().flatten();
await save('flattened.pdf', flat);
console.log(`Fixtures written to ${outDir}`);
