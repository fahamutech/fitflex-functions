#!/usr/bin/env node
// Flexi AI-2D1 · puts the proposed article drafts into a LOCAL knowledge base through the staff API, as drafts.
//
//   FLEXI_STAFF_TOKEN=<a synthetic author's session> node scripts/assistant/import-knowledge-drafts.mjs \
//     --base http://localhost:4310 [--file docs/ai/knowledge-drafts/flexi-knowledge-drafts-current.json] [--dry-run]
//
// What it does: reads the list of articles the server already has, and for every proposed draft whose key is NOT
// there, calls POST /admin/assistant/knowledge/articles. That is the same call the portal's "New article" makes, so
// every rule of the lifecycle applies and the signed-in author is recorded as the author.
// What it never does: it calls no other route. Nothing is submitted, approved, published or translated; an article
// that already exists (a draft someone edited, an approved or published one) is left exactly as it is; no source is
// marked as verified; nobody is granted a permission; the database is never written to directly.
// It refuses any address that is not this machine, and it refuses to run with NODE_ENV=production.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = '/admin/assistant/knowledge';
const DEFAULT_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'ai', 'knowledge-drafts', 'flexi-knowledge-drafts-current.json'); // AI-2D4: the latest version of every draft, never the first wording
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

/** The body POST /articles takes, from one entry of the export. Only fields the API accepts; no approval, no dates. */
export function draftBody(a) {
  return {
    articleKey: a.articleKey, categoryKey: a.categoryKey, audience: a.audience, authorisedRoles: a.authorisedRoles ?? [],
    productKey: a.productKey, requiredFlags: a.requiredFlags ?? [], sensitivity: a.sensitivity, capability: a.capability ?? 'explain',
    sourceRef: a.sourceRef, sourceVersion: a.sourceVersion ?? null,
    translations: [{ locale: 'en', title: a.en.title, question: a.en.question, answer: a.en.answer, alternativeQuestions: a.en.alternativeQuestions ?? [], keywords: a.en.keywords ?? [] }],
  };
}

/**
 * @param {object} o
 *   request  async (method, path, body?) => { status, body }   one staff API call, already authenticated
 *   articles the `articles` array of the export
 *   dryRun   report what would be created and create nothing
 * @returns {{ created: string[], existing: string[], failed: { articleKey, status, error }[], dryRun: boolean }}
 */
export async function importDrafts({ request, articles, dryRun = false }) {
  const keys = articles.map(a => a.articleKey);
  if (new Set(keys).size !== keys.length) throw new Error('the export names an article key twice');
  if (keys.some(k => /^(demo|synthetic|syn)-/i.test(k))) throw new Error('a proposed draft must not use a synthetic key');
  const have = new Set();
  for (let offset = 0; ; offset += 200) {
    const page = await request('GET', `${BASE}/articles?limit=200&offset=${offset}`);
    if (page.status !== 200) throw new Error(`could not read the existing articles (${page.status} ${page.body?.error ?? ''})`);
    for (const a of page.body.articles) have.add(a.articleKey);
    if (offset + 200 >= page.body.total) break;
  }
  const out = { created: [], existing: [], failed: [], dryRun };
  for (const a of articles) {
    if (have.has(a.articleKey)) { out.existing.push(a.articleKey); continue; }
    if (dryRun) { out.created.push(a.articleKey); continue; }
    const made = await request('POST', `${BASE}/articles`, draftBody(a));
    if (made.status === 200) out.created.push(a.articleKey);
    // Someone created it between the read and now: theirs stays.
    else if (made.status === 409 && made.body?.error === 'duplicate_article_key') out.existing.push(a.articleKey);
    else out.failed.push({ articleKey: a.articleKey, status: made.status, error: made.body?.error ?? null, problems: made.body?.problems ?? null });
  }
  return out;
}

async function main() {
  const args = process.argv.slice(2);
  const value = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
  const base = (value('--base') ?? '').replace(/\/$/, '');
  if (process.env.NODE_ENV === 'production') throw new Error('refused: NODE_ENV=production');
  if (!LOCAL.test(base)) throw new Error('refused: --base must be http://localhost:<port> (this procedure is for a local knowledge base only)');
  const token = process.env.FLEXI_STAFF_TOKEN;
  if (!token) throw new Error('set FLEXI_STAFF_TOKEN to the session of a local, synthetic account that holds knowledge_author');
  const file = value('--file') ?? DEFAULT_FILE;
  const { articles } = JSON.parse(fs.readFileSync(file, 'utf8'));
  const request = async (method, url, body) => {
    const res = await fetch(`${base}${url}`, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    let json = null; try { json = await res.json(); } catch { /* not JSON */ }
    return { status: res.status, body: json };
  };
  const out = await importDrafts({ request, articles, dryRun: args.includes('--dry-run') });
  console.log(`${out.dryRun ? 'Would create' : 'Created'} ${out.created.length} draft(s); left ${out.existing.length} existing article(s) untouched; ${out.failed.length} failed.`);
  for (const f of out.failed) console.log(`  failed ${f.articleKey}: ${f.status} ${f.error ?? ''} ${f.problems ? JSON.stringify(f.problems) : ''}`);
  if (out.failed.length) process.exitCode = 1;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e.message); process.exitCode = 1; });
