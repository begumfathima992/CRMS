// The fillable PDF the CRMS generates (form version A). Its field names are the keys of
// FORM_VERSIONS[A].fields in formMappings.js: rename a field here and you must rename it there.
import { PDFDocument, StandardFonts } from 'pdf-lib';

export const BLANK_FORM_PAGES = [
  {
    title: 'Person and safe contact / help needed',
    footer: 'Only share what feels safe. Don’t record detailed abuse histories, diagnoses or immigration documents here.',
    fields: [
      ['Person name to use', 'name'],
      ['Date of birth or age band', 'dateOfBirthOrAgeBand'],
      ['Language and access needs', 'languageAccessNeeds'],
      ['Safe address (optional)', 'safeAddress'],
      ['No fixed address (yes/no)', 'noFixedAddress'],
      ['Postcode', 'postcode'],
      ['Phone', 'phone'],
      ['Email', 'email'],
      ['Date of first contact (DD/MM/YYYY)', 'firstContactDate'],
      ['Support worker', 'workerName'],
      ['Contact arrangement', 'contactArrangement'],
      ['Safe contact methods', 'safeMethods'],
      ['Safe times and notes', 'safeTimes'],
      ['Privacy notice date (DD/MM/YYYY)', 'privacyNoticeDate'],
      ['Privacy notice version', 'privacyNoticeVersion'],
      ['Project / funded service', 'project'],
      ['Borough / area', 'area'],
      ['Circumstances', 'circumstances'],
      ['Circumstances in the person’s words', 'circumstancesOther'],
      ['Referral source', 'referralSource'],
    ],
  },
  {
    title: 'Support log / outcome / follow-up and sign-off',
    footer: 'Attendance or participation records do not represent an accredited qualification.',
    fields: [
      ['What is happening now?', 'happeningNow'],
      ['Person’s goal', 'goal'],
      ['Agreed next steps', 'agreedNextSteps'],
      ['Who is responsible?', 'responsible'],
      ['Review date (DD/MM/YYYY)', 'reviewDate'],
      ['Support log date (DD/MM/YYYY)', 'supportDate'],
      ['Support type', 'supportType'],
      ['What was provided?', 'supportDescription'],
      ['Support result / referral stage', 'supportResult'],
      ['Outcome result', 'outcome'],
      ['What changed?', 'whatChanged'],
      ['Person’s feedback (optional)', 'personFeedback'],
      ['How do we know?', 'evidence'],
      ['Evidence reference', 'evidenceReference'],
      ['Evidence location', 'evidenceLocation'],
      ['Outstanding needs', 'outstandingNeeds'],
      ['Next contact or closure date (DD/MM/YYYY)', 'nextContactOrClosureDate'],
      ['Status', 'status'],
      ['Recorded by', 'recordedBy'],
      ['Date completed (DD/MM/YYYY)', 'completedDate'],
      ['Restricted record reference only', 'safeguardingReference'],
      ['Who was alerted?', 'alertedWho'],
      ['When alerted? (DD/MM/YYYY)', 'alertedWhen'],
    ],
  },
];

/** @returns {Promise<PDFDocument>} an unsaved document, so callers (and tests) can fill it first */
export async function buildBlankForm({ caseId = '' } = {}) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const form = pdf.getForm();
  // The case ID is a read-only field, so an imported form can be matched to its reserved case.
  const caseIdField = form.createTextField('caseId');
  for (const spec of BLANK_FORM_PAGES) {
    const page = pdf.addPage([612, 792]);
    page.drawText('Community Rise | Charity no. 1220618 | Case ID:', { x: 42, y: 775, size: 8, font });
    caseIdField.addToPage(page, { x: 232, y: 771, width: 110, height: 13, borderWidth: 0 });
    page.drawText(spec.title, { x: 42, y: 755, size: 15, font });
    let y = 735;
    for (const [labelText, name] of spec.fields) {
      page.drawText(labelText, { x: 42, y, size: 9, font });
      form.createTextField(name).addToPage(page, { x: 42, y: y - 17, width: 520, height: 13, borderWidth: 0.6 });
      y -= 27;
    }
    page.drawText(spec.footer, { x: 42, y: 48, size: 8, font });
  }
  if (caseId) caseIdField.setText(caseId);
  caseIdField.enableReadOnly();
  return pdf;
}
