// Reads a filled Community Rise PDF form and turns it into a case preview.
// Nothing here touches the database: the caller decides about case IDs and saving.
import {
  PDFDocument, PDFName, PDFDict, PDFTextField, PDFCheckBox, PDFRadioGroup, PDFDropdown, PDFOptionList,
} from 'pdf-lib';
import { parseUkDate, findUkDate, looksLikeDate } from './dates.js';
import { FORM_VERSIONS, MIN_MATCHED_FIELDS, LOG_COLUMNS, OPTIONS, TARGET_LABELS } from './formMappings.js';

export const NO_FIELDS_MESSAGE = 'This PDF has no fillable fields. It may have been printed or scanned. '
  + 'You can attach it to a case as a scanned form and type the details in.';

// ------------------------------------------------------------------ reading fields

function checkboxOn(field) {
  const value = field.acroField.dict.lookup(PDFName.of('V'));
  if (value instanceof PDFName) return value.asString() !== '/Off';
  // Some editors only set the widget appearance state (/AS), not the field value.
  return field.acroField.getWidgets().some((widget) => {
    const state = widget.dict.lookup(PDFName.of('AS'));
    return state instanceof PDFName && state.asString() !== '/Off';
  });
}

function readField(field) {
  const name = field.getName();
  try {
    if (field instanceof PDFTextField) return { name, type: 'text', value: field.getText() ?? '' };
    if (field instanceof PDFCheckBox) return { name, type: 'checkbox', value: checkboxOn(field) };
    if (field instanceof PDFRadioGroup) return { name, type: 'radio', value: field.getSelected() ?? '' };
    if (field instanceof PDFDropdown) return { name, type: 'choice', value: field.getSelected().join(', ') };
    if (field instanceof PDFOptionList) return { name, type: 'choice', value: field.getSelected().join(', ') };
  } catch {
    return { name, type: 'unreadable', value: '' };
  }
  return { name, type: field.constructor.name.replace(/^PDF/, '').toLowerCase(), value: '' };
}

// Hierarchical names such as "form1[0].page1[0].name[0]" fall back to their last part.
function mappingKey(name, fields) {
  if (Object.hasOwn(fields, name)) return name;
  const short = name.split('.').pop().replace(/\[\d+\]$/, '');
  return Object.hasOwn(fields, short) ? short : null;
}

// ------------------------------------------------------------------ normalising values

const SYNONYMS = {
  contactArrangement: [
    [/not\s*(yet)?\s*agreed|unknown/, 'not yet agreed'],
    [/(person|they|i|client)\s*(will)?\s*(contact|call)|person_calls/, 'person will contact us'],
    [/agreed/, 'contact as agreed'],
  ],
  safeMethods: [
    [/voice/, 'voicemail'], [/sms|text/, 'text'], [/e-?mail/, 'email'], [/call|phone|tel/, 'phone'],
    [/post|letter/, 'post'], [/person|face/, 'in person'],
  ],
  circumstances: [
    [/abuse/, 'domestic abuse'], [/refugee|asylum/, 'refugee / asylum'], [/homeless|housing/, 'homeless / at risk'],
    [/disab/, 'disability need'], [/young|youth/, 'young person'], [/parent/, 'single parent'],
    [/prefer not|undisclosed/, 'prefer not to say'], [/^other$/, 'other'],
  ],
  status: [[/refer/, 'referred'], [/clos/, 'closed'], [/pause|on hold/, 'paused'], [/^open/, 'open']],
  outcome: [
    [/partl|partial/, 'partly met'], [/not met|unmet/, 'not met'], [/early/, 'too early'], [/unknown/, 'unknown'],
    [/mixed|other/, 'mixed'], [/^(goal )?met$/, 'met'],
  ],
  logType: [
    [/food|meal|grocer|hamper|pantry/, 'food'], [/cloth|coat|shoe|uniform/, 'clothing'],
    [/travel|bus|train|transport|fare|oyster|taxi/, 'travel'], [/class|course|lesson|workshop|esol|training/, 'class'],
    [/refer/, 'referral'], [/advice|advis|guidance|information|signpost/, 'advice'],
  ],
  logResult: [
    [/access(ed)?\s*confirmed|accessed/, 'access confirmed'], [/referr?(al|ed)/, 'referral made'],
    [/attend/, 'attended'], [/details|signpost|info/, 'details given'], [/receiv|collected|provided|given/, 'received'],
  ],
};

const OPTION_SET_FOR = {
  'case.contactArrangement': 'contactArrangement',
  'case.safeMethods': 'safeMethods',
  'case.circumstances': 'circumstances',
  'case.status': 'status',
  'outcome.result': 'outcome',
};

/** Returns { value, exact } or null when the text matches no option. */
export function normaliseOption(raw, setName) {
  const text = String(raw ?? '').trim().toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ');
  if (!text) return null;
  const options = OPTIONS[setName] ?? [];
  if (options.includes(text)) return { value: text, exact: true };
  for (const [pattern, value] of SYNONYMS[setName] ?? []) if (pattern.test(text)) return { value, exact: false };
  return null;
}

const ukDisplay = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const label = (target) => TARGET_LABELS[target] ?? target;

// ------------------------------------------------------------------ version detection

export function detectVersion(fieldNames) {
  const scores = FORM_VERSIONS.map((version) => {
    const matched = new Set(fieldNames.map((name) => mappingKey(name, version.fields)).filter(Boolean));
    return { version, matched: matched.size, known: Object.keys(version.fields).length };
  }).sort((a, b) => b.matched - a.matched || b.matched / b.known - a.matched / a.known);
  const best = scores[0];
  return {
    best: best && best.matched >= MIN_MATCHED_FIELDS ? best : null,
    scores: scores.map(({ version, matched, known }) => ({ id: version.id, layout: version.layout, label: version.label, matched, known })),
  };
}

// ------------------------------------------------------------------ mapping

function applyMapping(version, fields) {
  const out = { case: {}, outcome: {}, parts: {} };
  const logs = new Map();
  const singles = new Map();
  const caseIds = [];
  const warnings = [];
  const skippedFields = [];

  const put = (target, value) => {
    const [section, key] = target.split('.');
    const bucket = out[section];
    if (Array.isArray(value)) bucket[key] = [...new Set([...(bucket[key] ?? []), ...value])];
    else if (typeof value === 'string' && bucket[key]) bucket[key] = `${bucket[key]}\n${value}`;
    else bucket[key] = value;
  };

  for (const field of fields) {
    const key = mappingKey(field.name, version.fields);
    if (!key) {
      skippedFields.push({ name: field.name, reason: `Not a field on ${version.label}` });
      continue;
    }
    const rule = version.fields[key];
    const raw = typeof field.value === 'string' ? field.value.trim() : field.value;
    if (field.type === 'unreadable') {
      warnings.push(`The "${field.name}" field couldn't be read and was skipped.`);
      continue;
    }
    switch (rule.kind) {
      case 'text':
        if (raw) put(rule.to, raw);
        break;
      case 'date': {
        if (!raw) break;
        const iso = parseUkDate(raw, { past: rule.past });
        if (iso) put(rule.to, iso);
        else {
          warnings.push(`${label(rule.to)}: "${raw}" isn't a date we can read (use DD/MM/YYYY), so it was left empty.`);
        }
        break;
      }
      case 'dobOrAge':
        if (!raw) break;
        if (looksLikeDate(raw)) {
          const iso = parseUkDate(raw, { past: true });
          if (iso) put(rule.to, ukDisplay(iso));
          else warnings.push(`${label(rule.to)}: "${raw}" isn't a date we can read (use DD/MM/YYYY), so it was left empty.`);
        } else put(rule.to, raw);
        break;
      case 'flag':
        if (raw === true) put(rule.to, true);
        break;
      case 'yesNo':
        if (!raw) break;
        if (/^(y|yes|true|1|x|✓|✔)$/i.test(raw)) put(rule.to, true);
        else if (/^(n|no|false|0)$/i.test(raw)) put(rule.to, false);
        else warnings.push(`${label(rule.to)}: "${raw}" isn't yes or no, so it was left unticked.`);
        break;
      case 'multi':
        if (raw === true) put(rule.to, [rule.value]);
        break;
      case 'single':
        if (raw === true) singles.set(rule.to, [...(singles.get(rule.to) ?? []), rule.value]);
        break;
      case 'radio': {
        if (!raw) break;
        const mapped = rule.options[raw] ?? Object.entries(rule.options).find(([k]) => k.toLowerCase() === raw.toLowerCase())?.[1];
        if (mapped) put(rule.to, mapped);
        else warnings.push(`${label(rule.to)}: the form option "${raw}" isn't one we recognise, so it was left empty.`);
        break;
      }
      case 'choice': {
        if (!raw) break;
        const match = normaliseOption(raw, OPTION_SET_FOR[rule.to]);
        if (match) put(rule.to, match.value);
        else warnings.push(`${label(rule.to)}: "${raw}" doesn't match any of: ${rule.options.join(', ')}. Left empty; choose one on the review screen.`);
        break;
      }
      case 'list': {
        if (!raw) break;
        const items = raw.split(/[,;\n]+/).map((item) => item.trim()).filter(Boolean);
        const setName = OPTION_SET_FOR[rule.to];
        const known = [];
        const unknown = [];
        for (const item of items) {
          const match = rule.options ? normaliseOption(item, setName) : { value: item };
          if (match) known.push(match.value); else unknown.push(item);
        }
        if (known.length) put(rule.to, known);
        if (unknown.length) {
          if (rule.overflow) put(rule.overflow, `${label(rule.to)} (as written): ${unknown.join(', ')}`);
          else warnings.push(`${label(rule.to)}: ${unknown.map((item) => `"${item}"`).join(', ')} not recognised.`);
        }
        break;
      }
      case 'log':
        if (!raw) break;
        if (!logs.has(rule.row)) logs.set(rule.row, {});
        logs.get(rule.row)[rule.column] = raw;
        break;
      case 'caseId':
        if (raw) caseIds.push(raw);
        break;
      default:
        skippedFields.push({ name: field.name, reason: `No rule for ${rule.kind}` });
    }
  }

  for (const [target, values] of singles) {
    if (values.length === 1) put(target, values[0]);
    else warnings.push(`${label(target)}: more than one box was ticked (${values.join(', ')}), so it was left empty. Choose one on the review screen.`);
  }

  combineParts(out, warnings);
  const supportLogs = buildSupportLogs(logs, warnings);

  // The case form and the outcome review share their follow-up fields.
  const mirror = [['outstandingNeeds', 'outstandingNeeds'], ['nextContactOrClosureDate', 'nextContactDate'], ['status', 'status'], ['completedAt', 'completedAt']];
  for (const [from, to] of mirror) if (out.case[from] !== undefined && out.outcome[to] === undefined) out.outcome[to] = out.case[from];

  const normalisedIds = [...new Set(caseIds.map(normaliseCaseId))];
  if (normalisedIds.length > 1) {
    warnings.push(`The pages show different case IDs (${normalisedIds.join(', ')}). Using ${normalisedIds[0]}.`);
  }

  return { case: out.case, outcome: out.outcome, supportLogs, caseIdFromPdf: normalisedIds[0] ?? '', warnings, skippedFields };
}

function combineParts(out, warnings) {
  const p = out.parts;
  const c = out.case;
  if (p.preferredName || p.fullName) {
    c.name = p.preferredName || p.fullName;
    if (p.preferredName && p.fullName && p.preferredName !== p.fullName) {
      warnings.push('Both a full name and a preferred name were given. The preferred name is used as the name to use; the full name was not imported.');
    }
  }
  const dob = p.dob ? ukDisplay(p.dob) : '';
  if (dob || p.ageBand) {
    c.dateOfBirthOrAgeBand = dob && p.ageBand ? `${dob} (age band: ${p.ageBand})` : dob || p.ageBand;
  }
  if (p.language || p.access) {
    c.languageAccessNeeds = [p.language && `Language: ${p.language}`, p.access && `Access needs: ${p.access}`].filter(Boolean).join('; ');
  }
  if (p.addressNotGiven) {
    c.safeNotes = [c.safeNotes, 'Prefers not to give an address.'].filter(Boolean).join('\n');
  }
  if (p.privacy) {
    const found = findUkDate(p.privacy);
    if (found.iso) {
      c.privacyNoticeDate = found.iso;
      if (found.rest) c.privacyNoticeVersion = found.rest;
    } else {
      if (found.match) warnings.push(`Privacy notice: "${found.match}" isn't a date we can read, so only the text was kept as the version.`);
      c.privacyNoticeVersion = p.privacy;
    }
  }
  if (p.alerted) {
    const found = findUkDate(p.alerted);
    if (found.iso) {
      c.alertedWhen = found.iso;
      if (found.rest) c.alertedWho = found.rest;
    } else {
      if (found.match) warnings.push(`Who was alerted: "${found.match}" isn't a date we can read, so "When alerted" was left empty.`);
      c.alertedWho = p.alerted;
    }
  }
}

function buildSupportLogs(rows, warnings) {
  const entries = [];
  for (const [row, cells] of [...rows].sort(([a], [b]) => a - b)) {
    const notes = [];
    const entry = { row, contactDate: '', type: 'other', description: cells.description ?? '', result: '', notes: '' };
    if (cells.date) {
      const iso = parseUkDate(cells.date);
      if (iso) entry.contactDate = iso;
      else warnings.push(`Support log row ${row}: date "${cells.date}" isn't a date we can read (use DD/MM/YYYY), so it was left empty.`);
    } else {
      warnings.push(`Support log row ${row} has no date. Add one before saving, or untick the row.`);
    }
    const typeText = cells.type ?? cells.howType;
    if (typeText) {
      const match = normaliseOption(typeText, 'logType');
      entry.type = match?.value ?? 'other';
      if (!match?.exact) notes.push(`${LOG_COLUMNS[cells.type ? 'type' : 'howType'].label} on form: ${typeText}`);
    }
    if (cells.result) {
      const match = normaliseOption(cells.result, 'logResult');
      entry.result = match?.value ?? 'other';
      if (!match?.exact) notes.push(`Result on form: ${cells.result}`);
    }
    // Columns the CRMS support log has no field for are kept in the notes.
    for (const [column, meta] of Object.entries(LOG_COLUMNS)) {
      if (meta.note && cells[column]) notes.push(`${meta.label}: ${cells[column]}`);
    }
    entry.notes = notes.join('\n');
    entries.push(entry);
  }
  return entries;
}

// CR-YYYY-NNN, exactly as the counter writes it: three digits, or more only past 999 (CR-2026-1000).
// "CR-2026-0171" is rejected: it would be a second spelling of CR-2026-171.
export const CASE_ID_PATTERN = /^CR-\d{4}-(?:\d{3}|[1-9]\d{3,})$/;

export function normaliseCaseId(raw) {
  return String(raw ?? '').trim().toUpperCase().replace(/[‐-―−]/g, '-').replace(/\s+/g, '');
}

// ------------------------------------------------------------------ entry point

/**
 * @param {Buffer|Uint8Array} buffer PDF bytes
 * @returns {Promise<object>} status is one of: ok, no_fields, unrecognised, unreadable
 */
export async function analysePdf(buffer) {
  let pdf;
  try {
    pdf = await PDFDocument.load(buffer, { ignoreEncryption: true, updateMetadata: false });
  } catch (error) {
    return { status: 'unreadable', fieldCount: 0, fieldNames: [], reason: error.message,
      message: 'This PDF could not be opened. It may be damaged. You can attach it to a case as a scanned form and type the details in.' };
  }
  if (pdf.isEncrypted) {
    return { status: 'unreadable', fieldCount: 0, fieldNames: [], reason: 'encrypted',
      message: 'This PDF is password-protected, so its form fields can’t be read. Save an unprotected copy and import that, or attach it to a case as a scanned form.' };
  }
  let fields;
  try {
    fields = pdf.getForm().getFields().map(readField);
  } catch (error) {
    return { status: 'unreadable', fieldCount: 0, fieldNames: [], reason: error.message,
      message: 'The form fields in this PDF could not be read. You can attach it to a case as a scanned form and type the details in.' };
  }
  const fieldNames = fields.map((field) => field.name);
  if (fields.length === 0) return { status: 'no_fields', fieldCount: 0, fieldNames, message: NO_FIELDS_MESSAGE };

  const { best, scores } = detectVersion(fieldNames);
  if (!best) {
    return {
      status: 'unrecognised', fieldCount: fields.length, fieldNames, scores,
      message: `This PDF has ${fields.length} form field${fields.length === 1 ? '' : 's'}, but none of the Community Rise form versions match them. `
        + 'It may be a different document. You can attach it to a case as a scanned form and type the details in.',
    };
  }
  const mapped = applyMapping(best.version, fields);
  return {
    status: 'ok',
    version: { id: best.version.id, label: best.version.label, layout: best.version.layout ?? null },
    fieldCount: fields.length,
    matchedCount: best.matched,
    knownCount: best.known,
    fieldNames,
    scores,
    ...mapped,
  };
}
