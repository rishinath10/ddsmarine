// Contact-form enquiries: a private copy on disk, then an email through our
// own mail server.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const tls = require('tls');
const nodemailer = require('nodemailer');

const SMTP_HOST = process.env.SMTP_HOST || 'mail.ddsmarine.com';
const SMTP_PORT = Number(process.env.SMTP_PORT) || 465;
const SMTP_USER = process.env.SMTP_USER || 'info@ddsmarine.com';
const SMTP_PASS = process.env.SMTP_PASS;
const LEAD_TO_EMAIL = process.env.LEAD_TO_EMAIL || 'info@ddsmarine.com';

// Our mail server uses a self-signed certificate, so the site trusts exactly
// the one saved in this file and no other. If the mail server's certificate is
// replaced, sending stops and the start-up log prints the new one to save here.
// It is Poste.io's stock certificate, which other Poste.io servers share: fine
// while the site and mail server run on the same machine, but replace it with an
// official certificate (and delete the file) if they are ever separated.
const CERT_FILE = process.env.SMTP_CERT_FILE || path.join(__dirname, 'mail-server-cert.pem');

function pinnedCertificate() {
  if (!fs.existsSync(CERT_FILE)) return {}; // normal certificate checks
  const pem = fs.readFileSync(CERT_FILE, 'utf8');
  const expected = new crypto.X509Certificate(pem).fingerprint256;
  return {
    ca: [pem],
    checkServerIdentity: (host, cert) =>
      cert.fingerprint256 === expected ? undefined : new Error('The mail server certificate has changed.')
  };
}

const COPY_DIR = path.join(process.env.DATA_DIR || path.join(__dirname, 'data'), 'enquiries');
const COPY_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

const transport = SMTP_PASS
  ? nodemailer.createTransport({
      host: SMTP_HOST,
      port: SMTP_PORT,
      secure: SMTP_PORT === 465,
      requireTLS: true, // never send the password over an unencrypted link
      auth: { user: SMTP_USER, pass: SMTP_PASS },
      tls: pinnedCertificate(),
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 20000
    })
  : null;

const escapeHtml = (s) => String(s || '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Throws on any failure, so the visitor is never told a lost message was sent.
async function emailLead(lead) {
  if (!transport) throw new Error('SMTP_PASS is not set, cannot send contact form email.');
  const rows = [['Name', lead.name], ['Company', lead.company], ['Email', lead.email], ['Phone', lead.phone], ['Subject', lead.subject]];
  await transport.sendMail({
    from: { name: 'DDS Marine Website', address: SMTP_USER },
    to: LEAD_TO_EMAIL,
    replyTo: { name: lead.name, address: lead.email },
    subject: `New Website Enquiry: ${lead.subject}`,
    text: rows.map(([k, v]) => `${k}: ${v || '-'}`).join('\n') + `\n\nMessage:\n${lead.message}\n`,
    html: '<h2>New Website Enquiry</h2>'
      + rows.map(([k, v]) => `<p><strong>${k}:</strong> ${escapeHtml(v) || '&mdash;'}</p>`).join('')
      + `<p><strong>Message:</strong><br>${escapeHtml(lead.message).replace(/\n/g, '<br>')}</p>`
  });
}

// A disk problem must not stop the email, so failures here are only logged.
function saveCopy(file, record) {
  try {
    fs.mkdirSync(COPY_DIR, { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, JSON.stringify(record, null, 2), { mode: 0o600 });
  } catch (err) {
    console.error('Could not save enquiry copy:', err.message);
  }
}

async function handleLead(lead) {
  const received = new Date().toISOString();
  const file = path.join(COPY_DIR, `${received.replace(/[:.]/g, '-')}-${crypto.randomBytes(4).toString('hex')}.json`);
  saveCopy(file, { received, emailed: false, ...lead });
  await emailLead(lead);
  saveCopy(file, { received, emailed: true, ...lead });
}

function deleteOldCopies() {
  let names;
  try { names = fs.readdirSync(COPY_DIR); } catch { return; }
  for (const name of names) {
    const file = path.join(COPY_DIR, name);
    try {
      if (Date.now() - fs.statSync(file).mtimeMs > COPY_DAYS * DAY_MS) fs.unlinkSync(file);
    } catch (err) {
      console.error('Could not delete old enquiry copy:', err.message);
    }
  }
}

// Prints the mail server's certificate (public information). Only looks at the
// certificate: nothing is sent over this connection.
function logServerCertificate() {
  const socket = tls.connect({ host: SMTP_HOST, port: SMTP_PORT, servername: SMTP_HOST, rejectUnauthorized: false, timeout: 15000 }, () => {
    const cert = socket.getPeerX509Certificate();
    console.log(`Mail server certificate: ${cert.subject} | valid to ${cert.validTo} | ${cert.fingerprint256}\n${cert}`);
    socket.destroy();
  });
  socket.on('timeout', () => socket.destroy());
  socket.on('error', (err) => console.error('Could not read the mail server certificate:', err.message));
}

// Called once at start-up: reports in the log whether mail is working.
function startLeadMail() {
  deleteOldCopies();
  setInterval(deleteOldCopies, DAY_MS).unref();
  if (!transport) return console.warn('Contact form email is OFF: SMTP_PASS is not set.');
  transport.verify()
    .then(() => console.log(`Contact form email is ready (${SMTP_USER} via ${SMTP_HOST}:${SMTP_PORT}).`))
    .catch((err) => {
      console.error('Contact form email is NOT working:', err.message);
      if (SMTP_PORT === 465 && /certificate/i.test(err.message)) logServerCertificate();
    });
}

module.exports = { handleLead, startLeadMail };
