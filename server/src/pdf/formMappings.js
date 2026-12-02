// One mapping per version of the Community Rise paper form: PDF field name → CRMS field.
//
// Targets are "section.key":
//   case.*      the case record (same keys as the case editor)
//   outcome.*   the outcome review
//   log.N.*     support log row N (see LOG_COLUMNS)
//   parts.*     raw values combined by the version's `combine` step (multi-part fields)
//   caseId      the case ID printed on the form
//
// Rule kinds:
//   text       copy the text
//   date       parse as a UK date; unreadable → left empty with a warning
//   flag       checkbox → true
//   yesNo      text "yes"/"no" → true/false
//   multi      checkbox → add `value` to a list
//   single     checkbox in a choose-one group → `value` (several ticked → warning)
//   radio      radio group → options[exportValue]
//   choice     free text normalised to one of `options` (unmatched → warning)
//   list       comma-separated text → list, each item normalised to `options` when given;
//              items that match no option go to `overflow` (a text field) so nothing is lost
//   log        support log cell; column is one of LOG_COLUMNS
//   dobOrAge   date of birth (normalised to DD/MM/YYYY) or an age band kept as typed
//   caseId     the form's case ID

export const LOG_COLUMNS = {
  date: { label: 'Date' },
  staff: { label: 'Staff', note: true },
  mins: { label: 'Minutes', note: true },
  how: { label: 'How', note: true },
  type: { label: 'Type of help' },
  howType: { label: 'How / type' },
  description: { label: 'What we did or provided' },
  value: { label: 'Value (£)', note: true },
  result: { label: 'Result / referral stage' },
  evidence: { label: 'Evidence', note: true },
  follow: { label: 'Next action', note: true },
};

export const OPTIONS = {
  contactArrangement: ['contact as agreed', 'person will contact us', 'not yet agreed'],
  safeMethods: ['phone', 'text', 'email', 'voicemail', 'post', 'in person'],
  circumstances: ['domestic abuse', 'refugee / asylum', 'homeless / at risk', 'disability need', 'young person', 'single parent', 'other', 'prefer not to say'],
  status: ['open', 'referred', 'closed', 'paused'],
  outcome: ['met', 'partly met', 'not met', 'too early', 'unknown', 'mixed'],
  evidence: ["person's account", 'staff observation', 'delivery record', 'partner confirmation', 'document / receipt', 'evidence pending'],
  logType: ['food', 'clothing', 'travel', 'class', 'referral', 'advice', 'other'],
  logResult: ['details given', 'referral made', 'access confirmed', 'received', 'attended', 'other'],
};

// Human labels used in warnings and on the review screen.
export const TARGET_LABELS = {
  'case.name': 'Name to use',
  'case.dateOfBirthOrAgeBand': 'Date of birth or age band',
  'case.languageAccessNeeds': 'Language and access needs',
  'case.safeAddress': 'Safe address',
  'case.noFixedAddress': 'No fixed address',
  'case.postcode': 'Postcode',
  'case.phone': 'Phone',
  'case.email': 'Email',
  'case.firstContactDate': 'Date of first contact',
  'case.workerName': 'Support worker',
  'case.contactArrangement': 'Contact arrangement',
  'case.safeMethods': 'Safe methods',
  'case.safeTimes': 'Safe times',
  'case.safeNotes': 'Safe contact notes',
  'case.privacyNoticeDate': 'Privacy notice date',
  'case.privacyNoticeVersion': 'Privacy notice version',
  'case.project': 'Project / funded service',
  'case.area': 'Borough / area',
  'case.circumstances': 'Circumstances',
  'case.circumstancesOther': 'Other circumstances',
  'case.referralSource': 'Referral source',
  'case.happeningNow': 'What is happening now',
  'case.goal': 'Person’s goal',
  'case.agreedNextSteps': 'Agreed next steps',
  'case.responsible': 'Who is responsible',
  'case.reviewDate': 'Review date',
  'case.outstandingNeeds': 'Outstanding needs',
  'case.nextContactOrClosureDate': 'Next contact or closure date',
  'case.status': 'Status',
  'case.recordedBy': 'Recorded by',
  'case.completedAt': 'Date completed',
  'case.safeguardingReference': 'Restricted record reference',
  'case.alertedWho': 'Who was alerted',
  'case.alertedWhen': 'When alerted',
  'outcome.reviewDate': 'Outcome review date',
  'outcome.completedBy': 'Outcome completed by',
  'outcome.result': 'Outcome',
  'outcome.whatChanged': 'What changed',
  'outcome.feedback': 'Person’s feedback',
  'outcome.evidence': 'How we know (evidence)',
  'outcome.evidenceReference': 'Evidence reference',
  'outcome.evidenceLocation': 'Evidence location',
  'parts.dob': 'Date of birth',
};

const text = (to) => ({ kind: 'text', to });
const date = (to, opts = {}) => ({ kind: 'date', to, ...opts });
const flag = (to) => ({ kind: 'flag', to });
const yesNo = (to) => ({ kind: 'yesNo', to });
const multi = (to, value) => ({ kind: 'multi', to, value });
const single = (to, value) => ({ kind: 'single', to, value });
const radio = (to, options) => ({ kind: 'radio', to, options });
const choice = (to, options) => ({ kind: 'choice', to, options });
const list = (to, options, overflow) => ({ kind: 'list', to, options, overflow });
const log = (row, column) => ({ kind: 'log', row, column });
const caseId = () => ({ kind: 'caseId' });

// ---------------------------------------------------------------- Version A
// The fillable PDF generated by this CRMS (GET /api/documents/blank).
const versionA = {
  id: 'A',
  label: 'Version A: CRMS-generated fillable form',
  fields: {
    caseId: caseId(),
    name: text('case.name'),
    dateOfBirthOrAgeBand: { kind: 'dobOrAge', to: 'case.dateOfBirthOrAgeBand' },
    languageAccessNeeds: text('case.languageAccessNeeds'),
    safeAddress: text('case.safeAddress'),
    noFixedAddress: yesNo('case.noFixedAddress'),
    postcode: text('case.postcode'),
    phone: text('case.phone'),
    email: text('case.email'),
    firstContactDate: date('case.firstContactDate'),
    workerName: text('case.workerName'),
    contactArrangement: choice('case.contactArrangement', OPTIONS.contactArrangement),
    safeMethods: list('case.safeMethods', OPTIONS.safeMethods, 'case.safeNotes'),
    safeTimes: text('case.safeTimes'),
    safeNotes: text('case.safeNotes'),
    privacyNoticeDate: date('case.privacyNoticeDate'),
    privacyNoticeVersion: text('case.privacyNoticeVersion'),
    project: text('case.project'),
    area: text('case.area'),
    circumstances: list('case.circumstances', OPTIONS.circumstances, 'case.circumstancesOther'),
    circumstancesOther: text('case.circumstancesOther'),
    referralSource: text('case.referralSource'),
    happeningNow: text('case.happeningNow'),
    goal: text('case.goal'),
    agreedNextSteps: text('case.agreedNextSteps'),
    responsible: text('case.responsible'),
    reviewDate: date('case.reviewDate'),
    supportDate: log(1, 'date'),
    supportType: log(1, 'type'),
    supportDescription: log(1, 'description'),
    supportResult: log(1, 'result'),
    outcome: choice('outcome.result', OPTIONS.outcome),
    whatChanged: text('outcome.whatChanged'),
    personFeedback: text('outcome.feedback'),
    evidence: list('outcome.evidence'),
    evidenceReference: text('outcome.evidenceReference'),
    evidenceLocation: text('outcome.evidenceLocation'),
    outstandingNeeds: text('case.outstandingNeeds'),
    nextContactOrClosureDate: date('case.nextContactOrClosureDate'),
    status: choice('case.status', OPTIONS.status),
    recordedBy: text('case.recordedBy'),
    completedDate: date('case.completedAt'),
    safeguardingReference: text('case.safeguardingReference'),
    alertedWho: text('case.alertedWho'),
    alertedWhen: date('case.alertedWhen'),
  },
};

// ---------------------------------------------------------------- Version B
// The original 4-page Community Rise form (CR_Form.pdf), 80 fields.
const supportEntryB = (n) => ({
  [`e${n}_date`]: log(n, 'date'),
  [`e${n}_worker`]: log(n, 'staff'),
  [`e${n}_mins`]: log(n, 'mins'),
  [`e${n}_method`]: log(n, 'how'),
  [`e${n}_service`]: log(n, 'type'),
  [`e${n}_action`]: log(n, 'description'),
  [`e${n}_result`]: log(n, 'result'),
  [`e${n}_value`]: log(n, 'value'),
  [`e${n}_ev`]: log(n, 'evidence'),
  [`e${n}_follow`]: log(n, 'follow'),
});

const versionB = {
  id: 'B',
  label: 'Version B: original 4-page Community Rise form (CR_Form.pdf)',
  fields: {
    Case_ID: caseId(),
    full_name: text('parts.fullName'),
    preferred_name: text('parts.preferredName'),
    dob: date('parts.dob', { past: true }),
    age_band: text('parts.ageBand'),
    address: text('case.safeAddress'),
    postcode: text('case.postcode'),
    address_status_no_fixed: flag('case.noFixedAddress'),
    address_status_not_given: flag('parts.addressNotGiven'),
    telephone: text('case.phone'),
    email: text('case.email'),
    language: text('parts.language'),
    access: text('parts.access'),
    Contact_arrangement: radio('case.contactArrangement', {
      agreed: 'contact as agreed', person_calls: 'person will contact us', unknown: 'not yet agreed',
    }),
    safe_method_call: multi('case.safeMethods', 'phone'),
    safe_method_text: multi('case.safeMethods', 'text'),
    safe_method_email: multi('case.safeMethods', 'email'),
    safe_method_voice: multi('case.safeMethods', 'voicemail'),
    safe_method_post: multi('case.safeMethods', 'post'),
    safe_method_in_person: multi('case.safeMethods', 'in person'),
    contact_conditions: text('case.safeNotes'),
    open_date: date('case.firstContactDate'),
    intake_worker: text('case.workerName'),
    privacy_notice: text('parts.privacy'),
    case_project: text('case.project'),
    case_area: text('case.area'),
    situation_abuse: multi('case.circumstances', 'domestic abuse'),
    situation_refugee: multi('case.circumstances', 'refugee / asylum'),
    situation_housing: multi('case.circumstances', 'homeless / at risk'),
    situation_disabled: multi('case.circumstances', 'disability need'),
    situation_youth: multi('case.circumstances', 'young person'),
    situation_parent: multi('case.circumstances', 'single parent'),
    situation_other: multi('case.circumstances', 'other'),
    situation_undisclosed: multi('case.circumstances', 'prefer not to say'),
    other_context: text('case.circumstancesOther'),
    referral_source: text('case.referralSource'),
    starting_point: text('case.happeningNow'),
    desired_change: text('case.goal'),
    action_plan: text('case.agreedNextSteps'),
    plan_owner: text('case.responsible'),
    plan_due: date('case.reviewDate'),
    safeguard_ref: text('case.safeguardingReference'),
    safeguard_when: text('parts.alerted'),
    ...supportEntryB(1),
    ...supportEntryB(2),
    review_date: date('outcome.reviewDate'),
    reviewer: text('outcome.completedBy'),
    Outcome_status: radio('outcome.result', {
      met: 'met', partly: 'partly met', unmet: 'not met', too_early: 'too early', unknown: 'unknown', other: 'mixed',
    }),
    change: text('outcome.whatChanged'),
    participant_voice: text('outcome.feedback'),
    source_person: multi('outcome.evidence', "person's account"),
    source_observed: multi('outcome.evidence', 'staff observation'),
    source_record: multi('outcome.evidence', 'delivery record'),
    source_partner: multi('outcome.evidence', 'partner confirmation'),
    source_document: multi('outcome.evidence', 'document / receipt'),
    source_pending: multi('outcome.evidence', 'evidence pending'),
    evidence_index: text('outcome.evidenceReference'),
    remaining: text('case.outstandingNeeds'),
    next_review: date('case.nextContactOrClosureDate'),
    case_status: choice('case.status', OPTIONS.status),
    sign_worker: text('case.recordedBy'),
    sign_date: date('case.completedAt'),
  },
};

// ---------------------------------------------------------------- Version C
// The 2-page short form (CR_Form_Short.pdf). Two layouts are in circulation:
//   8 log rows × 5 columns (104 fields): date, staff, type of help, what we did, result
//   6 log rows × 8 columns (112 fields): date, staff, mins, how/type, what we did, £ value, result, evidence ref
// Both share every other field, so they are one version with two support-log layouts.
const shortCommon = {
  case_id_p1: caseId(),
  case_id_p2: caseId(),
  name: text('case.name'),
  dob_age: { kind: 'dobOrAge', to: 'case.dateOfBirthOrAgeBand' },
  language: text('case.languageAccessNeeds'),
  address: text('case.safeAddress'),
  postcode: text('case.postcode'),
  phone: text('case.phone'),
  email: text('case.email'),
  first_contact: date('case.firstContactDate'),
  staff_first: text('case.workerName'),
  contact_arr_0: flag('case.noFixedAddress'),
  contact_arr_1: single('case.contactArrangement', 'contact as agreed'),
  contact_arr_2: single('case.contactArrangement', 'person will contact us'),
  contact_arr_3: single('case.contactArrangement', 'not yet agreed'),
  ...Object.fromEntries(OPTIONS.safeMethods.map((value, i) => [`safe_method_${i}`, multi('case.safeMethods', value)])),
  safe_notes: text('case.safeNotes'),
  privacy: text('parts.privacy'),
  project: text('case.project'),
  area: text('case.area'),
  ...Object.fromEntries(OPTIONS.circumstances.map((value, i) => [`circ_${i}`, multi('case.circumstances', value)])),
  circ_other: text('case.circumstancesOther'),
  referred_by: text('case.referralSource'),
  now: text('case.happeningNow'),
  goal: text('case.goal'),
  next_steps: text('case.agreedNextSteps'),
  next_who: text('case.responsible'),
  next_date: date('case.reviewDate'),
  sg_ref: text('case.safeguardingReference'),
  sg_alerted: text('parts.alerted'),
  rev_date: date('outcome.reviewDate'),
  rev_staff: text('outcome.completedBy'),
  ...Object.fromEntries(OPTIONS.outcome.map((value, i) => [`outcome_${i}`, single('outcome.result', value)])),
  changed: text('outcome.whatChanged'),
  feedback: text('outcome.feedback'),
  ...Object.fromEntries(OPTIONS.evidence.map((value, i) => [`evidence_${i}`, multi('outcome.evidence', value)])),
  evidence_ref: text('outcome.evidenceReference'),
  followup: text('case.outstandingNeeds'),
  next_contact: date('case.nextContactOrClosureDate'),
  status: choice('case.status', OPTIONS.status),
  signed: text('case.recordedBy'),
  completed: date('case.completedAt'),
};

const logGrid = (rows, columns) => Object.fromEntries(
  Array.from({ length: rows }, (_, r) => columns.map((column, c) => [`log${r + 1}_c${c}`, log(r + 1, column)])).flat(),
);

const versionC5 = {
  id: 'C',
  layout: '8 support-log rows × 5 columns',
  label: 'Version C: 2-page short form (CR_Form_Short.pdf)',
  fields: { ...shortCommon, ...logGrid(8, ['date', 'staff', 'type', 'description', 'result']) },
};

const versionC8 = {
  id: 'C',
  layout: '6 support-log rows × 8 columns',
  label: 'Version C: 2-page short form (CR_Form_Short.pdf)',
  fields: { ...shortCommon, ...logGrid(6, ['date', 'staff', 'mins', 'howType', 'description', 'value', 'result', 'evidence']) },
};

export const FORM_VERSIONS = [versionA, versionB, versionC5, versionC8];

// Fewer recognised field names than this and the PDF is treated as some other document.
export const MIN_MATCHED_FIELDS = 3;
