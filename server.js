require('dotenv').config();

const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const bodyParser = require('body-parser');
const compression = require('compression');
const { marked } = require('marked');
const { visitorCounter } = require('./visitor-counter');

const app = express();
const PORT = process.env.PORT || 3000;

const RESEND_API_KEY = process.env.RESEND_API_KEY;
const LEAD_TO_EMAIL = process.env.LEAD_TO_EMAIL || 'info@ddsmarine.com';
const RESEND_FROM = process.env.RESEND_FROM || 'DDS Marine Website <onboarding@resend.dev>';

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Sends a contact-form submission to LEAD_TO_EMAIL via the Resend API
// (https://api.resend.com/emails). Throws on any failure — the caller
// decides how to handle that (never silently treat a failed send as
// success).
async function sendLeadEmail({ name, company, email, phone, subject, message }) {
  if (!RESEND_API_KEY) {
    throw new Error('RESEND_API_KEY is not set — cannot send contact form email.');
  }

  const html = `
    <h2>New Website Enquiry</h2>
    <p><strong>Name:</strong> ${escapeHtml(name)}</p>
    <p><strong>Company:</strong> ${escapeHtml(company) || '&mdash;'}</p>
    <p><strong>Email:</strong> ${escapeHtml(email)}</p>
    <p><strong>Phone:</strong> ${escapeHtml(phone) || '&mdash;'}</p>
    <p><strong>Subject:</strong> ${escapeHtml(subject)}</p>
    <p><strong>Message:</strong><br>${escapeHtml(message).replace(/\n/g, '<br>')}</p>
  `.trim();

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: RESEND_FROM,
      to: [LEAD_TO_EMAIL],
      reply_to: email,
      subject: `New Website Enquiry: ${subject}`,
      html,
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Resend API responded ${res.status}: ${body}`);
  }

  return res.json();
}

// Set EJS as the view engine
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

// "2026-11-06" -> "6 November 2026" for display. Anything unparseable is
// shown as it was written rather than as "Invalid Date".
app.locals.formatDate = function (iso) {
  const d = new Date(String(iso) + 'T00:00:00Z');
  if (isNaN(d)) return iso;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
};

// Middleware
// Send the bare domain to www with a permanent redirect, so there is one
// canonical host for search engines and visitors.
app.use((req, res, next) => {
  const host = (req.get('host') || '').toLowerCase();
  if (host === 'ddsmarine.com' || host.startsWith('ddsmarine.com:')) {
    return res.redirect(301, SITE_URL + req.originalUrl);
  }
  next();
});
app.disable('x-powered-by');
// Standard security headers. No full Content-Security-Policy yet: the site
// uses inline scripts and loads Google Analytics and LinkedIn from their own
// servers, so only framing is restricted (stops clickjacking).
app.use((req, res, next) => {
  res.set({
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Content-Security-Policy': "frame-ancestors 'self'",
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
    'Cross-Origin-Opener-Policy': 'same-origin'
  });
  next();
});
app.use(compression());
// Browser caching. Files requested with a ?v= fingerprint (the stylesheet and
// the optimised pictures) can be kept for a year, because a changed file gets
// a new address. Other pictures are kept for a week, PDFs for an hour.
app.use('/assets', express.static(path.join(__dirname, 'assets'), {
  setHeaders(res, filePath) {
    if (res.req.query.v) res.set('Cache-Control', 'public, max-age=31536000, immutable');
    else if (/\.pdf$/i.test(filePath)) res.set('Cache-Control', 'public, max-age=3600');
    else res.set('Cache-Control', 'public, max-age=604800');
  }
}));

// One address per page: /about/, /About and /about.html all go to /about
// with a permanent redirect. Leading slashes are collapsed so a crafted
// "//other-site" path can never redirect visitors away from this site.
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  let clean = req.path.replace(/^[\/\\]+/, '/').toLowerCase().replace(/\.html$/, '');
  if (clean === '/index') clean = '/';
  if (clean.length > 1) clean = clean.replace(/\/+$/, '') || '/';
  if (clean === req.path) return next();
  const query = req.originalUrl.indexOf('?');
  res.redirect(301, clean + (query === -1 ? '' : req.originalUrl.slice(query)));
});
// Behind Dokploy's Traefik proxy (one hop): use X-Forwarded-For so each
// visitor's real IP reaches the visitor counter, not the proxy's.
app.set('trust proxy', 1);
app.use(visitorCounter);
app.use(bodyParser.urlencoded({ extended: false, limit: '20kb' }));
app.use(bodyParser.json({ limit: '20kb' }));

const SITE_URL = 'https://www.ddsmarine.com';

// Analytics. Both IDs are public (they appear in every page's source).
// Tracking only runs on the live host (see views/partials/analytics-head.ejs),
// so local and preview copies of the site never send data.
// LINKEDIN_PARTNER_ID: the numeric Insight Tag ID from LinkedIn Campaign
// Manager (DDS Marine: 10541924). Set the env var to '' to switch it off.
const GA_MEASUREMENT_ID = 'G-RGTB72YLP8';
const LINKEDIN_PARTNER_ID = process.env.LINKEDIN_PARTNER_ID || '10541924';
app.locals.analytics = { gaId: GA_MEASUREMENT_ID, linkedinPartnerId: LINKEDIN_PARTNER_ID, host: 'www.ddsmarine.com' };
const ORG_ID = SITE_URL + '/#organization';
const FOUNDER_ID = SITE_URL + '/team#capt-dinesh';

// Fingerprint of the built stylesheet, so browsers fetch it again only when
// it changes. `npm run build:css` creates the file.
app.locals.cssVersion = (() => {
  try {
    return crypto.createHash('md5').update(fs.readFileSync(path.join(__dirname, 'assets/site.css'))).digest('hex').slice(0, 8);
  } catch (err) {
    console.error('assets/site.css is missing: run "npm run build:css"');
    return '0';
  }
})();

// img(src, sizes): the src/srcset/size attributes for a picture, using the
// small WebP copies made by scripts/optimize-images.py. A picture without
// copies is served as it is, so new uploads work straight away.
let imageManifest = {};
try {
  imageManifest = JSON.parse(fs.readFileSync(path.join(__dirname, 'assets/opt/manifest.json'), 'utf-8'));
} catch (err) {
  console.error('Error loading image manifest:', err.message);
}
app.locals.img = function (src, sizes = '100vw') {
  const entry = imageManifest[src];
  if (!entry) return `src="${escapeHtml(src)}"`;
  const variants = entry.variants;
  const middle = variants.find((v) => v.w >= 1280) || variants[variants.length - 1];
  return `src="${middle.src}" srcset="${variants.map((v) => `${v.src} ${v.w}w`).join(', ')}" sizes="${sizes}" width="${entry.width}" height="${entry.height}"`;
};
// Full-width banner photos: on a phone the picture is cropped to a tall
// strip, so it has to be larger than the screen is wide.
app.locals.heroSizes = '(max-width: 1023px) 90vh, 100vw';

// ---------- Structured data ----------
const FOUNDER = {
  '@type': 'Person',
  '@id': FOUNDER_ID,
  name: 'Capt. Dinesh Naidu KC',
  alternateName: ['Capt. Dineshnaidu Kalaichelvan', 'Capt. Dinesh'],
  jobTitle: 'Founder & Managing Director',
  url: FOUNDER_ID,
  worksFor: { '@id': ORG_ID }
};

// Blog bylines are either Capt. Dinesh or the intelligence desk (a team, so
// an Organization rather than a Person).
function authorSchema(name) {
  if (/dinesh/i.test(name || '')) return FOUNDER;
  if (/desk|team|dds marine/i.test(name || '')) return { '@type': 'Organization', name, url: SITE_URL + '/intelligence', parentOrganization: { '@id': ORG_ID } };
  return { '@type': 'Person', name };
}
app.locals.authorIsFounder = (name) => /dinesh/i.test(name || '');

const PAGE_NAMES = {
  about: 'About', services: 'Services', partners: 'Partners', projects: 'Projects', team: 'Team', contact: 'Contact',
  faq: 'FAQ', privacy: 'Privacy & Cookies', careers: 'Careers', blog: 'Blog', dashboard: 'Dashboard', intelligence: 'Intelligence'
};
// Home > Section > Page, for every page below the homepage.
app.locals.breadcrumbSchema = function (pagePath, leafName) {
  const parts = String(pagePath || '/').split('/').filter(Boolean);
  if (!parts.length || !PAGE_NAMES[parts[0]]) return '';
  const crumbs = [{ name: 'Home', url: SITE_URL + '/' }, { name: PAGE_NAMES[parts[0]], url: SITE_URL + '/' + parts[0] }];
  if (parts[1]) crumbs.push({ name: leafName, url: SITE_URL + '/' + parts[0] + '/' + parts[1] });
  return ldJson({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: crumbs.map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: c.name, item: c.url }))
  });
};

// Serialises a schema.org object for a <script type="application/ld+json">
// block. "<" is escaped so HTML inside values (job descriptions, etc.) can
// never close the script tag early.
function ldJson(obj) {
  return JSON.stringify(obj).replace(/</g, '\\u003c');
}

// Search results cut meta descriptions off around 155-160 characters, so
// longer excerpts are trimmed at a word boundary rather than mid-word.
function metaDescription(text, max = 155) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  return cut.slice(0, cut.lastIndexOf(' ')).replace(/[,;:—–-]+$/, '') + '…';
}

// Helper: load blog posts from JSON
function loadBlogPosts() {
  const filePath = path.join(__dirname, 'blog-posts.json');
  try {
    const data = fs.readFileSync(filePath, 'utf-8');
    const posts = JSON.parse(data);
    return posts.filter(p => p.published).sort((a, b) => new Date(b.date) - new Date(a.date));
  } catch (err) {
    console.error('Error loading blog posts:', err.message);
    return [];
  }
}

// Load ALL posts (including drafts) for preview
function loadAllPosts() {
  const filePath = path.join(__dirname, 'blog-posts.json');
  try {
    const data = fs.readFileSync(filePath, 'utf-8');
    return JSON.parse(data).sort((a, b) => new Date(b.date) - new Date(a.date));
  } catch (err) {
    console.error('Error loading all posts:', err.message);
    return [];
  }
}

// Helper: load intelligence issues from JSON
function loadIntelligenceIssues() {
  const filePath = path.join(__dirname, 'intelligence-issues.json');
  try {
    const data = fs.readFileSync(filePath, 'utf-8');
    const issues = JSON.parse(data);
    return issues.filter(i => i.published).sort((a, b) => new Date(b.date) - new Date(a.date));
  } catch (err) {
    console.error('Error loading intelligence issues:', err.message);
    return [];
  }
}

// Load ALL issues (including drafts)
function loadAllIntelligenceIssues() {
  const filePath = path.join(__dirname, 'intelligence-issues.json');
  try {
    const data = fs.readFileSync(filePath, 'utf-8');
    return JSON.parse(data).sort((a, b) => new Date(b.date) - new Date(a.date));
  } catch (err) {
    console.error('Error loading all intelligence issues:', err.message);
    return [];
  }
}

// Helper: load FAQ sections from JSON. Each section has an id, a title and
// items of { question, answer (trusted HTML, may contain links), featured? }.
// The /faq page, its FAQPage schema, the homepage preview and llms.txt all
// read this one file, so they can never disagree.
function loadFaqSections() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, 'faq.json'), 'utf-8'));
  } catch (err) {
    console.error('Error loading FAQ:', err.message);
    return [];
  }
}

// Site-relative links in an answer, made absolute for structured data and
// llms.txt (mailto: and full URLs are left as they are).
function absolutiseLinks(html) {
  return String(html).replace(/href="\//g, `href="${SITE_URL}/`);
}

// HTML answer -> plain markdown (links become [text](url)) for llms.txt.
function answerToMarkdown(html) {
  return absolutiseLinks(html)
    .replace(/<a href="([^"]+)">([^<]+)<\/a>/g, '[$2]($1)')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&');
}

// Helper: load career postings from JSON
function loadCareers() {
  const filePath = path.join(__dirname, 'careers.json');
  try {
    const data = fs.readFileSync(filePath, 'utf-8');
    const postings = JSON.parse(data);
    return postings.filter(p => p.published).sort((a, b) => new Date(b.date) - new Date(a.date));
  } catch (err) {
    console.error('Error loading careers:', err.message);
    return [];
  }
}

// Load ALL postings (including drafts) for preview
function loadAllCareers() {
  const filePath = path.join(__dirname, 'careers.json');
  try {
    const data = fs.readFileSync(filePath, 'utf-8');
    return JSON.parse(data).sort((a, b) => new Date(b.date) - new Date(a.date));
  } catch (err) {
    console.error('Error loading all careers:', err.message);
    return [];
  }
}

// Helper: load the detailed service pages (/services/<id>)
function loadServicePages() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, 'service-pages.json'), 'utf-8'));
  } catch (err) {
    console.error('Error loading service pages:', err.message);
    return {};
  }
}

// Helper: load the service list shown on /services (also used for its
// structured data). "icon" is inline SVG.
function loadServices() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, 'services.json'), 'utf-8'));
  } catch (err) {
    console.error('Error loading services:', err.message);
    return [];
  }
}

// Slugify heading text for in-page jump-link anchors
function slugify(text) {
  return text
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-');
}

// Renders an issue's Markdown content file to HTML (with anchored headings)
// and returns a table of contents plus an estimated reading time.
function renderIssueContent(issue) {
  const empty = { html: '', toc: [], readingTimeMin: 0 };
  if (!issue || !issue.contentFile) return empty;

  const filePath = path.join(__dirname, issue.contentFile);
  let md;
  try {
    md = fs.readFileSync(filePath, 'utf-8');
  } catch (err) {
    console.error('Error loading intelligence content file:', err.message);
    return empty;
  }

  // Slugs must come from the SAME raw markdown text used for the table of
  // contents, not from post-render HTML (which entity-escapes "&" etc. and
  // would otherwise produce mismatched ids like "clean-amp-product-tankers"
  // vs a toc link of "clean-product-tankers").
  const allTokens = marked.lexer(md);
  const headingTokens = allTokens.filter((t) => t.type === 'heading');

  const seen = new Map();
  const orderedSlugs = headingTokens.map((t) => {
    const base = slugify(t.text);
    const count = seen.get(base) || 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base}-${count + 1}`;
  });

  let headingIndex = 0;
  const html = marked.parse(md)
    .replace(/<h([1-6])>/g, (match, level) => {
      const slug = orderedSlugs[headingIndex] || '';
      headingIndex += 1;
      return `<h${level} id="${slug}">`;
    })
    // Wide tables (freight-rate grids, incident logs) are wider than a phone
    // screen and have no responsive handling by default; without this they
    // force the entire page layout wider, causing horizontal page scroll.
    // Scope the scroll to the table itself instead.
    .replace(/<table>/g, '<div class="overflow-x-auto -mx-1 px-1"><table>')
    .replace(/<\/table>/g, '</table></div>');

  const toc = headingTokens
    .map((t, i) => ({ text: t.text, slug: orderedSlugs[i], depth: t.depth }))
    .filter((t) => t.depth === 2);

  const wordCount = md.split(/\s+/).filter(Boolean).length;
  const readingTimeMin = Math.max(1, Math.round(wordCount / 200));

  return { html, toc, readingTimeMin };
}

// ---------- Dashboard ----------
// Mid-point of the numbers in a stat value: "US$97.8–98.5/bbl" -> 98.15,
// "US$830.50/mt" -> 830.5. Returns null when the value holds no number.
function statMidpoint(value) {
  const nums = (String(value || '').match(/\d[\d,]*(?:\.\d+)?/g) || []).map((n) => parseFloat(n.replace(/,/g, '')));
  if (!nums.length) return null;
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

// One point per published issue for a stat label, oldest first — the
// history behind the dashboard's trend charts. Issues that did not carry
// the stat are skipped rather than guessed.
function statHistory(issues, label) {
  return issues
    .slice()
    .sort((a, b) => new Date(a.date) - new Date(b.date))
    .map((i) => {
      const stat = (i.stats || []).find((s) => s.label === label);
      const value = stat ? statMidpoint(stat.value) : null;
      return value === null ? null : { issueNumber: i.issueNumber, date: i.date, value, text: stat.value };
    })
    .filter(Boolean);
}

// The dashboard always reflects the newest published issue. Its detailed
// sections come from that issue's optional "dashboard" block in
// intelligence-issues.json; the headline figures, risk level and trend
// charts come from fields every issue already has.
function loadDashboard() {
  const issues = loadIntelligenceIssues();
  const issue = issues[0] || null;
  if (!issue) return null;
  return {
    issue,
    issueNo: String(issue.issueNumber).padStart(3, '0'),
    dash: issue.dashboard || null,
    history: {
      brent: statHistory(issues, 'Brent Crude'),
      vlsfo: statHistory(issues, 'Singapore VLSFO')
    }
  };
}

// Static SEO files
app.get('/robots.txt', (req, res) => res.sendFile(path.join(__dirname, 'robots.txt')));

function latestDate(items) {
  return items.map((i) => i.date).filter(Boolean).sort().pop() || null;
}

// Search results cut titles at about 65 characters: use the first version
// that fits, or the last (shortest) one.
const fitTitle = (...options) => options.find((t) => t.length <= 65) || options[options.length - 1];

// RSS feed of the weekly issues and blog posts, newest first.
app.get('/rss.xml', (req, res) => res.redirect(301, '/feed.xml'));
app.get('/feed.xml', (req, res) => {
  const items = [
    ...loadIntelligenceIssues().map((i) => ({
      title: `Issue ${String(i.issueNumber).padStart(3, '0')}: ${i.headline || i.title}`,
      url: `${SITE_URL}/intelligence/${i.slug}`, date: i.date, text: i.excerpt, category: 'Weekly Maritime Intelligence'
    })),
    ...loadBlogPosts().map((p) => ({
      title: p.title, url: `${SITE_URL}/blog/${p.slug}`, date: p.date, text: p.excerpt, category: 'Blog'
    }))
  ].sort((a, b) => new Date(b.date) - new Date(a.date)).slice(0, 30);
  const rssDate = (d) => new Date(d).toUTCString();

  const xml = '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">\n<channel>\n'
    + '  <title>DDS Marine: Maritime Intelligence and News</title>\n'
    + `  <link>${SITE_URL}/intelligence</link>\n`
    + '  <description>Weekly maritime intelligence and company news from DDS Marine Energy Services, Malaysia.</description>\n'
    + '  <language>en</language>\n'
    + `  <atom:link href="${SITE_URL}/feed.xml" rel="self" type="application/rss+xml" />\n`
    + (items.length ? `  <lastBuildDate>${rssDate(items[0].date)}</lastBuildDate>\n` : '')
    + items.map((i) => `  <item>\n    <title>${escapeHtml(i.title)}</title>\n    <link>${i.url}</link>\n    <guid isPermaLink="true">${i.url}</guid>\n    <pubDate>${rssDate(i.date)}</pubDate>\n    <category>${i.category}</category>\n    <description>${escapeHtml(i.text)}</description>\n  </item>\n`).join('')
    + '</channel>\n</rss>\n';

  res.type('application/rss+xml').send(xml);
});

// Built from the JSON data files on each request, so every published blog
// post, intelligence issue and job posting is listed automatically — no
// hand-editing when new content goes up.
app.get('/sitemap.xml', (req, res) => {
  const posts = loadBlogPosts();
  const issues = loadIntelligenceIssues();
  const careers = loadCareers();

  const entries = [
    { loc: '/', lastmod: latestDate([...posts, ...issues]) },
    { loc: '/about' },
    { loc: '/services' },
    ...Object.entries(loadServicePages()).map(([id, p]) => ({ loc: '/services/' + id, lastmod: p.reviewed })),
    { loc: '/partners' },
    { loc: '/projects' },
    { loc: '/team' },
    { loc: '/contact' },
    { loc: '/faq' },
    { loc: '/privacy' },
    { loc: '/careers', lastmod: latestDate(careers) },
    ...careers.map((p) => ({ loc: '/careers/' + p.slug, lastmod: p.date })),
    { loc: '/blog', lastmod: latestDate(posts) },
    ...posts.map((p) => ({ loc: '/blog/' + p.slug, lastmod: p.date })),
    { loc: '/dashboard', lastmod: latestDate(issues) },
    { loc: '/intelligence', lastmod: latestDate(issues) },
    ...issues.map((i) => ({ loc: '/intelligence/' + i.slug, lastmod: i.date }))
  ];

  const xml = '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
    + entries.map((e) => `  <url><loc>${SITE_URL}${e.loc}</loc>${e.lastmod ? `<lastmod>${e.lastmod}</lastmod>` : ''}</url>`).join('\n')
    + '\n</urlset>\n';

  res.type('application/xml').send(xml);
});

// llms.txt (https://llmstxt.org) — a plain-markdown summary of the site for
// AI assistants and answer engines. Generated from the same data files so it
// always lists the current intelligence issues and open roles.
app.get('/llms.txt', (req, res) => {
  const issues = loadIntelligenceIssues();
  const posts = loadBlogPosts();
  const careers = loadCareers();

  const lines = [
    '# DDS Marine Energy Services',
    '',
    '> DDS Marine Energy Services Sdn. Bhd. is a marine energy services company headquartered in Penang, Malaysia (founded 2020). It provides ship-to-ship (STS) transfer services, deep-draft vessel pilotage, mooring master services, bunkering, ship chartering and brokerage, and marine advisory across the Straits of Malacca and Southeast Asia, with offices in Kuala Lumpur, Muar and Singapore and a network reaching Hong Kong, India and Dubai.',
    '',
    'Headquarters: 3J-13-1 Straits Quay, Jalan Seri Tanjung Pinang, Tanjung Tokong, 10470 Pulau Pinang, Malaysia. Phone: +60 16-506 3003. Email: info@ddsmarine.com. Founder & Managing Director: Capt. Dinesh Naidu KC.',
    '',
    '## Company',
    '',
    `- [Services](${SITE_URL}/services): STS services provider, marine advisory for the Malacca Straits, mooring master services, POAC services, deep-draft vessel pilotage, bunker survey, OVID inspection, oil spill response, deslopping and tank cleaning, fresh water and provision supply, oil and gas consultancy, ship chartering and brokerage, marine insurance claims, yacht repairs/sales/marketing, bunker fuel supply, DP survey and DP trial, and pre-purchase inspections.`,
    `- [About](${SITE_URL}/about): company history since 2020 and operating principles.`,
    `- [Projects](${SITE_URL}/projects): examples of completed marine operations.`,
    `- [Partners](${SITE_URL}/partners): industry partners and alliance network.`,
    `- [Team](${SITE_URL}/team): leadership and specialists.`,
    `- [Contact](${SITE_URL}/contact): enquiries and office locations.`,
    `- [News feed (RSS)](${SITE_URL}/feed.xml): the latest weekly issues and blog posts.`,
    '',
    '## Service pages',
    '',
    ...Object.entries(loadServicePages()).map(([id, p]) => `- [${p.name}](${SITE_URL}/services/${id}): ${p.answer}`),
    '',
    '## DDS Weekly Maritime Intelligence',
    '',
    `- [Maritime Risk & Market Dashboard](${SITE_URL}/dashboard): one-page view of the latest issue — risk level, Hormuz and Gulf incidents, oil and bunker prices, freight sentiment and the seven-day outlook. Updated weekly.`,
    '',
    'A weekly briefing on crude and product tanker markets, Singapore and Fujairah bunker pricing, sanctions and compliance, and Southeast Asia maritime and STS risk, written by DDS Marine with named sources for every figure.',
    '',
    ...issues.map((i) => `- [Issue ${String(i.issueNumber).padStart(3, '0')}: ${i.headline || i.title}](${SITE_URL}/intelligence/${i.slug}) (${i.date}): ${i.excerpt}`),
    ''
  ];

  if (posts.length) {
    lines.push('## Blog', '', ...posts.map((p) => `- [${p.title}](${SITE_URL}/blog/${p.slug}) (${p.date}): ${p.excerpt}`), '');
  }
  if (careers.length) {
    lines.push('## Careers', '', ...careers.map((p) => `- [${p.title}](${SITE_URL}/careers/${p.slug}) — ${p.type}, ${p.location}: ${p.excerpt}`), '');
  }
  const faqSections = loadFaqSections();
  if (faqSections.length) {
    lines.push('## FAQ', '', `Full list: ${SITE_URL}/faq`, '');
    faqSections.forEach((s) => {
      lines.push(`### ${s.title}`, '');
      s.items.forEach((item) => lines.push(`**${item.question}**`, '', answerToMarkdown(item.answer), ''));
    });
  }

  res.type('text/plain; charset=utf-8').send(lines.join('\n'));
});

// Routes
app.get('/', (req, res) => {
    const blogPosts = loadBlogPosts();
    const intelligenceIssues = loadIntelligenceIssues();
    // Homepage shows a short preview of the featured questions only. It
    // carries no FAQPage schema — the full, marked-up FAQ lives on /faq, so
    // the same questions are never marked up on two pages.
    const faqs = loadFaqSections().flatMap((s) => s.items).filter((i) => i.featured);

    res.render('index', {
        title: 'DDS Marine Energy Services | Marine Operations Malaysia',
        description: 'DDS Marine provides STS operations, pilotage, bunkering, chartering and marine advisory from Penang across the Straits of Malacca.',
        path: '/',
        articleSchema: ldJson({
            '@context': 'https://schema.org',
            '@type': 'WebSite',
            '@id': SITE_URL + '/#website',
            url: SITE_URL + '/',
            name: 'DDS Marine Energy Services',
            alternateName: 'DDS Marine',
            inLanguage: 'en',
            publisher: { '@id': ORG_ID }
        }),
        blogPosts: blogPosts,
        faqs: faqs,
        latestIssue: intelligenceIssues[0] || null,
        dashboard: loadDashboard()
    });
});

app.get('/faq', (req, res) => {
    const sections = loadFaqSections();

    // FAQPage schema is generated from the same sections the page renders,
    // so every marked-up question and answer is visible on the page, word
    // for word. Answer links are made absolute; the text is unchanged.
    const faqSchema = ldJson({
        '@context': 'https://schema.org',
        '@type': 'FAQPage',
        '@id': SITE_URL + '/faq#faqpage',
        url: SITE_URL + '/faq',
        name: 'Frequently Asked Questions About DDS Marine',
        publisher: { '@id': ORG_ID },
        mainEntity: sections.flatMap((s) => s.items).map((item) => ({
            '@type': 'Question',
            name: item.question,
            acceptedAnswer: { '@type': 'Answer', text: absolutiseLinks(item.answer) }
        }))
    });

    res.render('faq', {
        title: 'Frequently Asked Questions | DDS Marine',
        description: "Find answers about DDS Marine's STS operations, tanker chartering, bunkering, marine advisory and POAC services in Malaysia and the Straits of Malacca.",
        path: '/faq',
        articleSchema: faqSchema,
        sections: sections
    });
});

app.get('/about', (req, res) => {
    res.render('about', { 
        title: 'About Us | DDS Marine Energy Services',
        description: 'Learn about DDS Marine Energy Services, our history since 2020, and our commitment to safety, integrity, and global maritime excellence.',
        path: '/about',
        ogImage: 'https://www.ddsmarine.com/assets/offshore-rig.jpg'
    });
});

app.get('/services', (req, res) => {
    const services = loadServices();
    const servicePages = loadServicePages();
    const serviceUrl = (id) => SITE_URL + (servicePages[id] ? '/services/' + id : '/services#' + id);
    const servicesSchema = ldJson({
        '@context': 'https://schema.org',
        '@type': 'ItemList',
        name: 'DDS Marine services',
        numberOfItems: services.length,
        itemListElement: services.map((s, i) => ({
            '@type': 'ListItem',
            position: i + 1,
            item: {
                '@type': 'Service',
                '@id': servicePages[s.id] ? serviceUrl(s.id) + '#service' : serviceUrl(s.id),
                url: serviceUrl(s.id),
                name: s.title,
                description: s.summary + ' ' + s.detail,
                provider: { '@id': ORG_ID }
            }
        }))
    });
    res.render('services', {
        services: services,
        servicePages: servicePages,
        articleSchema: servicesSchema,
        title: 'Services | DDS Marine Operations & Advisory',
        description: 'Comprehensive marine solutions including Ship-to-Ship (STS) transfers, deep-draft pilotage, mooring master services, and POAC services.',
        path: '/services',
        ogImage: 'https://www.ddsmarine.com/assets/sts-operation.jpg'
    });
});

// Individual service pages, from service-pages.json. The key is the same id
// used in services.json; services without an entry only appear on /services.
app.get('/services/:id', (req, res, next) => {
    const pages = loadServicePages();
    const page = Object.hasOwn(pages, req.params.id) ? pages[req.params.id] : null;
    if (!page) return next();
    const url = SITE_URL + '/services/' + req.params.id;
    const serviceSchema = ldJson({
        '@context': 'https://schema.org',
        '@graph': [
            {
                '@type': 'Service',
                '@id': url + '#service',
                url: url,
                name: page.name,
                serviceType: page.name,
                description: page.answer,
                image: SITE_URL + page.image,
                provider: { '@id': ORG_ID },
                areaServed: ['Malaysia', 'Straits of Malacca', 'Southeast Asia']
            },
            {
                '@type': 'FAQPage',
                '@id': url + '#faq',
                mainEntity: page.faqs.map((f) => ({
                    '@type': 'Question',
                    name: f.question,
                    acceptedAnswer: { '@type': 'Answer', text: absolutiseLinks(f.answer) }
                }))
            }
        ]
    });
    res.render('service', {
        page: page,
        related: page.related.filter((id) => pages[id]).map((id) => ({ id: id, name: pages[id].name })),
        reviewedLabel: new Date(page.reviewed).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }),
        title: page.title,
        description: page.description,
        path: '/services/' + req.params.id,
        crumbName: page.name,
        articleSchema: serviceSchema,
        ogImage: SITE_URL + page.image,
        ogImageAlt: page.imageAlt
    });
});

app.get('/partners', (req, res) => {
    res.render('partners', { 
        title: 'Partners | DDS Marine Global Network',
        description: 'DDS Marine collaborates with industry leaders like Petronas, Shell, and Swire Shipping to deliver top-tier marine and energy trading solutions.',
        path: '/partners'
    });
});

app.get('/projects', (req, res) => {
    res.render('projects', { 
        title: 'Projects & Operations | DDS Marine',
        description: 'Explore our portfolio of successful marine operations, vessel chartering, and strategic advisory projects across the globe.',
        path: '/projects'
    });
});

app.get('/team', (req, res) => {
    res.render('team', { 
        title: 'Team | Capt. Dinesh & DDS Marine Leadership',
        description: 'Meet the experienced leadership team behind DDS Marine, led by Founder and Managing Director Capt. Dinesh Naidu KC.',
        path: '/team',
        articleSchema: ldJson({ '@context': 'https://schema.org', '@type': 'ProfilePage', url: SITE_URL + '/team', mainEntity: FOUNDER })
    });
});

app.get('/contact', (req, res) => {
    res.render('contact', {
        title: 'Contact Us | DDS Marine Energy Services',
        description: 'Get in touch with DDS Marine for your maritime operations, advisory, and commercial inquiries at our Penang headquarters.',
        path: '/contact',
        formError: req.query.error === '1'
    });
});

app.get('/privacy', (req, res) => {
    res.render('privacy', {
        title: 'Privacy & Cookies | DDS Marine Energy Services',
        description: 'How DDS Marine Energy Services handles personal data and uses cookies on ddsmarine.com, and how to change your cookie choice.',
        path: '/privacy'
    });
});

app.get('/thankyou', (req, res) => {
    res.render('thankyou', {
        title: 'Message Received | DDS Marine',
        description: 'Thank you for contacting DDS Marine Energy Services. We will get back to you shortly.',
        path: '/thankyou',
        noindex: true
    });
});

// Blog routes
app.get('/blog', (req, res) => {
    const posts = loadBlogPosts();
    res.render('blog', { 
        title: 'Blog | DDS Marine Energy Services',
        description: 'Industry insights, company updates, and technical knowledge from the DDS Marine team.',
        path: '/blog',
        posts: posts,
        post: null
    });
});

app.get('/blog/:slug', (req, res) => {
    const posts = loadAllPosts();
    const post = posts.find(p => p.slug === req.params.slug);
    if (!post) {
        return res.status(404).render('404', {
            title: 'Post Not Found | DDS Marine',
            description: 'The blog post you are looking for does not exist.',
            path: req.path,
            noindex: true
        });
    }
    const postImage = post.ogImage || SITE_URL + '/assets/hero-ship.jpg';
    const articleSchema = ldJson({
        '@context': 'https://schema.org',
        '@type': 'BlogPosting',
        headline: post.title,
        description: post.description || post.excerpt,
        image: [postImage],
        datePublished: post.date,
        dateModified: post.date,
        author: authorSchema(post.author),
        publisher: { '@id': ORG_ID },
        mainEntityOfPage: { '@type': 'WebPage', '@id': SITE_URL + '/blog/' + post.slug },
        keywords: (post.tags || []).join(', ')
    });

    res.render('blog', {
        // "seoTitle" is an optional shorter title for search results only.
        title: fitTitle((post.seoTitle || post.title) + ' | DDS Marine Blog', (post.seoTitle || post.title) + ' | DDS Marine'),
        // An optional "description" field overrides the excerpt for search
        // and share previews; the excerpt still drives the blog cards.
        description: metaDescription(post.description || post.excerpt),
        path: '/blog/' + post.slug,
        crumbName: post.title,
        // Drafts can be previewed by link but must stay out of search.
        noindex: !post.published,
        ogType: 'article',
        ogTitle: post.title,
        ogImageAlt: post.ogImageAlt || post.title,
        articlePublished: post.date,
        ogImage: postImage,
        ogImageWidth: post.ogImage ? post.ogImageWidth : 1920,
        ogImageHeight: post.ogImage ? post.ogImageHeight : 1080,
        articleSchema: articleSchema,
        posts: [],
        post: post
    });
});

// Careers routes
app.get('/careers', (req, res) => {
    const postings = loadCareers();
    res.render('careers', {
        title: 'Careers | DDS Marine Energy Services',
        description: 'Explore open roles at DDS Marine Energy Services and join our team of mariners, advisors and operators in Penang, Malaysia.',
        path: '/careers',
        postings: postings,
        posting: null
    });
});

app.get('/careers/:slug', (req, res) => {
    const postings = loadAllCareers();
    const posting = postings.find(p => p.slug === req.params.slug);
    if (!posting) {
        return res.status(404).render('404', {
            title: 'Position Not Found | DDS Marine',
            description: 'The job posting you are looking for does not exist.',
            path: req.path,
            noindex: true
        });
    }
    // JobPosting structured data makes the role eligible for Google's job
    // search listings. validThrough is only emitted when a posting sets it —
    // no expiry date is invented.
    const employmentTypes = { 'full-time': 'FULL_TIME', 'part-time': 'PART_TIME', 'contract': 'CONTRACTOR', 'temporary': 'TEMPORARY', 'internship': 'INTERN' };
    const jobSchema = {
        '@context': 'https://schema.org',
        '@type': 'JobPosting',
        title: posting.title,
        description: posting.description,
        datePosted: posting.date,
        employmentType: employmentTypes[String(posting.type || '').toLowerCase()] || undefined,
        hiringOrganization: {
            '@type': 'Organization',
            '@id': ORG_ID,
            name: 'DDS Marine Energy Services',
            sameAs: SITE_URL,
            logo: SITE_URL + '/assets/dds-logo-transparent.png'
        },
        jobLocation: {
            '@type': 'Place',
            address: {
                '@type': 'PostalAddress',
                addressLocality: posting.addressLocality || undefined,
                addressRegion: posting.addressRegion || undefined,
                addressCountry: posting.addressCountry || 'MY'
            }
        },
        occupationalCategory: posting.department,
        directApply: false
    };
    if (posting.validThrough) jobSchema.validThrough = posting.validThrough;

    res.render('careers', {
        title: fitTitle(posting.title + ' | Careers | DDS Marine', posting.title + ' | DDS Marine'),
        description: metaDescription(posting.excerpt),
        path: '/careers/' + posting.slug,
        crumbName: posting.title,
        noindex: !posting.published,
        ogImage: SITE_URL + '/assets/offshore-rig.jpg',
        articleSchema: ldJson(jobSchema),
        postings: [],
        posting: posting
    });
});

// Dashboard: a one-page view of the latest weekly issue's key figures.
app.get('/dashboard', (req, res) => {
    const dashboard = loadDashboard();
    if (!dashboard) {
        return res.status(404).render('404', {
            title: 'Dashboard Not Available | DDS Marine',
            description: 'The maritime dashboard is not available yet.',
            path: req.path,
            noindex: true
        });
    }
    res.render('dashboard', {
        title: 'Maritime Risk & Market Dashboard | DDS Marine',
        description: 'Weekly dashboard of Hormuz and Gulf incidents, Brent and WTI, Singapore and Fujairah bunker prices, tanker freight sentiment and the seven-day outlook.',
        path: '/dashboard',
        articleSchema: ldJson({
            '@context': 'https://schema.org',
            '@type': 'WebPage',
            '@id': SITE_URL + '/dashboard',
            url: SITE_URL + '/dashboard',
            name: 'Maritime Risk & Market Dashboard',
            description: (dashboard.dash && dashboard.dash.summary) || dashboard.issue.excerpt,
            dateModified: dashboard.issue.date,
            about: ['Strait of Hormuz shipping risk', 'Brent and WTI crude oil prices', 'Singapore and Fujairah bunker prices', 'Tanker freight market'],
            isBasedOn: SITE_URL + '/intelligence/' + dashboard.issue.slug,
            publisher: { '@id': ORG_ID }
        }),
        dashboard: dashboard
    });
});

// Intelligence routes
app.get('/intelligence', (req, res) => {
    const issues = loadIntelligenceIssues();
    res.render('intelligence', {
        title: 'DDS Weekly Maritime Intelligence | DDS Marine',
        description: 'Weekly analysis of crude and product tanker markets, bunker pricing, sanctions and compliance, and Southeast Asia maritime risk from DDS Marine.',
        path: '/intelligence',
        issues: issues,
        issue: null
    });
});

app.get('/intelligence/:slug', (req, res) => {
    const allIssues = loadAllIntelligenceIssues();
    const issue = allIssues.find(i => i.slug === req.params.slug);
    if (!issue) {
        return res.status(404).render('404', {
            title: 'Issue Not Found | DDS Marine',
            description: 'The intelligence issue you are looking for does not exist.',
            path: req.path,
            noindex: true
        });
    }

    const published = loadIntelligenceIssues();
    const idx = published.findIndex(i => i.slug === issue.slug);
    const prevIssue = idx >= 0 ? published[idx + 1] : null; // older
    const nextIssue = idx > 0 ? published[idx - 1] : null;  // newer

    const { html: contentHtml, toc, readingTimeMin } = renderIssueContent(issue);
    const ogImageUrl = issue.coverImage ? 'https://www.ddsmarine.com' + issue.coverImage : 'https://www.ddsmarine.com/assets/offshore-rig.jpg';

    const issueNo = String(issue.issueNumber).padStart(3, '0');
    const pageTitle = issue.headline
        ? fitTitle(`Issue ${issueNo}: ${issue.headline} | DDS Marine`, `${issue.headline} | DDS Issue ${issueNo}`)
        : issue.title + ' | DDS Marine';

    const articleSchema = ldJson({
        '@context': 'https://schema.org',
        '@type': 'NewsArticle',
        headline: issue.headline ? `DDS Maritime Intelligence Issue ${issueNo}: ${issue.headline}` : issue.title,
        description: issue.excerpt,
        image: [ogImageUrl],
        datePublished: issue.date,
        dateModified: issue.date,
        author: FOUNDER,
        publisher: { '@id': ORG_ID },
        mainEntityOfPage: { '@type': 'WebPage', '@id': SITE_URL + '/intelligence/' + issue.slug },
        articleSection: 'Maritime Intelligence',
        keywords: 'Strait of Hormuz, tanker market, bunker prices, Singapore, Fujairah, ship-to-ship transfer, sanctions, maritime risk',
        isAccessibleForFree: true
    });

    res.render('intelligence', {
        title: pageTitle,
        description: metaDescription(issue.excerpt),
        path: '/intelligence/' + issue.slug,
        crumbName: `Issue ${issueNo}: ${issue.headline || issue.title}`,
        ogType: 'article',
        articlePublished: issue.date,
        noindex: !issue.published,
        ogImage: ogImageUrl,
        articleSchema: articleSchema,
        issues: [],
        issue: issue,
        contentHtml: contentHtml,
        toc: toc,
        readingTimeMin: readingTimeMin,
        prevIssue: prevIssue,
        nextIssue: nextIssue
    });
});

// Contact form handler — sends the lead to LEAD_TO_EMAIL via Resend.
// Contact-form flood protection: at most 5 submissions per visitor IP per
// hour, held in memory (resets on restart, which is fine for this purpose).
const FORM_LIMIT = 5, FORM_WINDOW_MS = 60 * 60 * 1000;
const formHits = new Map();
function formRateLimited(ip) {
    const now = Date.now();
    const hits = (formHits.get(ip) || []).filter(t => now - t < FORM_WINDOW_MS);
    hits.push(now);
    formHits.set(ip, hits);
    if (formHits.size > 5000) {
        for (const [k, v] of formHits) if (!v.some(t => now - t < FORM_WINDOW_MS)) formHits.delete(k);
    }
    return hits.length > FORM_LIMIT;
}
const FIELD_MAX = { name: 120, company: 160, email: 200, phone: 40, subject: 200, message: 5000 };
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

// Contact form handler — sends the lead to LEAD_TO_EMAIL via Resend.
app.post('/send-mail', async (req, res) => {
    const body = req.body || {};
    // Honeypot: the "website" field is hidden from people; bots fill it in.
    // Pretend success so the bot learns nothing.
    if (body.website) return res.redirect('/thankyou');

    const f = {};
    for (const k of Object.keys(FIELD_MAX)) f[k] = typeof body[k] === 'string' ? body[k].trim() : '';
    const { name, company, email, phone, subject, message } = f;

    if (!name || !email || !subject || !message || !EMAIL_RE.test(email) ||
        Object.keys(FIELD_MAX).some(k => f[k].length > FIELD_MAX[k])) {
        return res.redirect('/contact?error=1');
    }
    if (formRateLimited(req.ip)) {
        console.warn('Contact form rate limit hit');
        return res.redirect('/contact?error=1');
    }

    try {
        await sendLeadEmail({ name, company, email, phone, subject: subject.replace(/[\r\n]+/g, ' '), message });
        console.log(`Contact form lead sent to ${LEAD_TO_EMAIL} - Subject: ${subject}`);
        res.redirect('/thankyou');
    } catch (err) {
        console.error('Failed to send contact form email:', err.message);
        res.redirect('/contact?error=1');
    }
});

// 404 handler
app.use((req, res, next) => {
    res.status(404).render('404', {
        title: 'Page Not Found | DDS Marine',
        description: 'The page you are looking for does not exist.',
        path: req.path,
        noindex: true
    });
});

// Start server
app.listen(PORT, () => {
    console.log(`Server is running on http://localhost:${PORT}`);
});
