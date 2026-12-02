import bcrypt from 'bcryptjs';
import { pool, inTransaction } from '../src/db.js';
import { encrypt } from '../src/crypto.js';

const passwords = {
  admin: process.env.SEED_ADMIN_PASSWORD,
  safeguarding: process.env.SEED_SAFEGUARDING_PASSWORD,
  worker: process.env.SEED_WORKER_PASSWORD,
};
for (const [name, password] of Object.entries(passwords)) {
  if (!password || password.length < 12) throw new Error(`${name} seed password must be at least 12 characters.`);
}

async function seedUser(name, email, role, workerId, password) {
  const hash = await bcrypt.hash(password, 12);
  const { rows } = await pool.query(
    `INSERT INTO users(name,email,password_hash,role,worker_id)
     VALUES($1,$2,$3,$4,$5)
     ON CONFLICT(email) DO UPDATE SET name=EXCLUDED.name,password_hash=EXCLUDED.password_hash,
       role=EXCLUDED.role,worker_id=EXCLUDED.worker_id,active=true
     RETURNING id,name,email,role,worker_id`,
    [name, email, hash, role, workerId],
  );
  return rows[0];
}

try {
  const admin = await seedUser('Community Rise Admin', 'admin@communityrise.local', 'admin', null, passwords.admin);
  await seedUser('Community Rise Safeguarding Lead', 'safeguarding@communityrise.local', 'safeguarding_lead', null, passwords.safeguarding);
  const workerOne = await seedUser('Jordan Example', 'jordan@communityrise.local', 'support_worker', 'SW-001', passwords.worker);
  const workerTwo = await seedUser('Taylor Example', 'taylor@communityrise.local', 'support_worker', 'SW-002', passwords.worker);

  await inTransaction(async (client) => {
    const records = [
      {
        caseId: 'CR-2026-011', worker: workerOne, name: 'Alex Example', date: '2026-01-12', project: 'Community Support',
        area: 'Bristol', status: 'open', circumstances: ['homeless / at risk'], goal: 'Find stable temporary accommodation',
        firstContactDate: '2026-01-12', languageAccessNeeds: 'English', contactArrangement: 'contact as agreed',
      },
      {
        caseId: 'CR-2026-012', worker: workerOne, name: 'Sam Example', date: '2026-02-04', project: 'Skills and Wellbeing',
        area: 'Bristol', status: 'open', circumstances: ['single parent'], goal: 'Build confidence and access local support',
        firstContactDate: '2026-02-04', languageAccessNeeds: 'English', contactArrangement: 'person will contact us',
      },
      {
        caseId: 'CR-2026-013', worker: workerTwo, name: 'Morgan Example', date: '2026-03-19', project: 'Community Support',
        area: 'Bath and North East Somerset', status: 'referred', circumstances: ['refugee / asylum'],
        goal: 'Understand local services', firstContactDate: '2026-03-19', languageAccessNeeds: 'Interpreter preferred',
        contactArrangement: 'contact as agreed',
      },
      {
        caseId: 'CR-2026-014', worker: workerTwo, name: 'Casey Example', date: '2026-04-08', project: 'Skills and Wellbeing',
        area: 'South Gloucestershire', status: 'closed', circumstances: ['disability need'],
        goal: 'Attend a confidence-building group', firstContactDate: '2026-04-08', languageAccessNeeds: 'Step-free venue',
        contactArrangement: 'not yet agreed',
      },
      {
        caseId: 'CR-2026-015', worker: workerOne, name: 'Riley Example', date: '2026-05-21', project: 'Community Support',
        area: 'Bristol', status: 'open', circumstances: ['other'], circumstancesOther: 'Support finding a local activity',
        goal: 'Explore a community activity', firstContactDate: '2026-05-21', contactArrangement: 'contact as agreed',
      },
    ];
    for (const record of records) {
      const { rows } = await client.query(
        `INSERT INTO cases(case_id,worker_id,status,source,form_data_enc,created_by,recorded_by,completed_at)
         VALUES($1,$2,$3,'paper',$4,$5,$5,$6)
         ON CONFLICT(case_id) DO UPDATE SET form_data_enc=EXCLUDED.form_data_enc
         RETURNING id,case_id`,
        [
          record.caseId,
          record.worker.id,
          record.status,
          encrypt({ ...record, workerId: record.worker.id, source: 'paper' }),
          admin.id,
          record.status === 'closed' ? '2026-06-30' : null,
        ],
      );
      const casePk = rows[0].id;
      const support = {
        contactDate: record.date,
        type: record.status === 'referred' ? 'referral' : 'advice',
        description: 'Discussed the person’s priorities and agreed an appropriate next step.',
        result: record.status === 'referred' ? 'referral made' : 'details given',
      };
      await client.query(
        `INSERT INTO support_logs(case_id,payload_enc,contact_date,created_by)
         SELECT $1,$2,$3,$4 WHERE NOT EXISTS (SELECT 1 FROM support_logs WHERE case_id=$1)`,
        [casePk, encrypt(support), record.date, record.worker.id],
      );
      await client.query(
        `INSERT INTO outcomes(case_id,payload_enc,review_date,completed_by)
         VALUES($1,$2,$3,$4) ON CONFLICT(case_id) DO NOTHING`,
        [
          casePk,
          encrypt({
            reviewDate: '2026-06-30', completedBy: record.worker.name,
            result: record.status === 'closed' ? 'met' : 'too early',
            whatChanged: record.status === 'closed' ? 'The person attended the agreed activity.' : 'The person is considering their options.',
            feedback: '', evidence: ['person’s account'], evidenceReference: '', evidenceLocation: '',
            outstandingNeeds: '', nextContactDate: '2026-07-14',
          }),
          '2026-06-30',
          record.worker.id,
        ],
      );
    }

    await client.query(
      `INSERT INTO yearly_counters(kind,year,last_number) VALUES('case',2026,15)
       ON CONFLICT(kind,year) DO UPDATE SET last_number=greatest(yearly_counters.last_number,15)`,
    );
    const certificateDetails = {
      recipientType: 'client', name: 'Casey Example', course: 'Confidence and Job Readiness Classes',
      date: '2026-06-30', startDate: '2026-06-01', endDate: '2026-06-30', hours: 8,
      issuedBy: admin.name,
    };
    const caseRecord = await client.query("SELECT id FROM cases WHERE case_id='CR-2026-014'");
    await client.query(
      `INSERT INTO certificates(certificate_id,recipient_type,case_id,details_enc,issued_by)
       VALUES('CERT-2026-001','client',$1,$2,$3) ON CONFLICT(certificate_id) DO NOTHING`,
      [caseRecord.rows[0].id, encrypt(certificateDetails), admin.id],
    );
    await client.query(
      `INSERT INTO yearly_counters(kind,year,last_number) VALUES('certificate',2026,1)
       ON CONFLICT(kind,year) DO UPDATE SET last_number=greatest(yearly_counters.last_number,1)`,
    );
  });
  console.log('Seeded fictional users, five cases, support logs, outcomes and one certificate.');
  console.log('Admin: admin@communityrise.local | Safeguarding: safeguarding@communityrise.local');
  console.log('Support workers: jordan@communityrise.local and taylor@communityrise.local');
} finally {
  await pool.end();
}
