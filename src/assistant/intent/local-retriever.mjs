// Flexi AI-3A (§6) · a LOCAL, OFFLINE retrieval component for the evaluation lab.
//
// What it is: sparse retrieval. Each eligible article's own questions, title and keywords are turned into weighted
// terms (words as the language resource reads them, plus letter trigrams, weighted by how rare a term is across the
// articles: TF-IDF) and compared with the question by cosine similarity. It runs on this machine, in this process,
// from the repository's own files. No model is downloaded, no network is used and no package is added.
//
// What it is NOT: a neural embedding model or a language model. This development environment has none installed
// (checked 2026-12-28: no local model runtime, no embedding library). Its results describe THIS component only and
// say nothing about what an embedding model or an LLM would score. It stands in the place such a component would
// take, so that the bounded hybrid designs and their safety rules can be built, measured and tested now.
//
// It keeps the reader contract of intent-reader.mjs: it is given the question and the candidate articles' questions,
// titles and keywords (never an answer text, a record or a price) and proposes article keys with a score. It writes
// no words a customer sees and decides nothing about who may see what.
import { understand, ACTIVE_LEXICON } from '../knowledge/query-understanding.mjs';

const STOP = new Set('a an the is are was were be do does did can could will would should i you we they it my your our me to of in on at and or for with about from by as what where when why how which who please if so but not no there here that this'.split(' '));
const flat = text => String(text ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** The terms of one text: its words as read (same-meaning words folded, verb roots read), and letter trigrams of its raw words. */
function terms(text, lexicon) {
  const f = understand(text, lexicon);
  const out = new Map(); const add = (t, w) => out.set(t, (out.get(t) ?? 0) + w);
  for (const w of f.words) if (w.length > 1 && !STOP.has(w)) add(`w:${w}`, 1);
  for (const a of f.actions) add(`a:${a}`, 1.5);
  for (const o of f.objects) add(`o:${o}`, 1.5);
  if (f.head) add(`h:${f.head}`, 1);
  for (const word of flat(text).split(' ')) { if (word.length < 4 || STOP.has(word)) continue; const w = ` ${word} `; for (let i = 0; i + 3 <= w.length; i += 1) add(`g:${w.slice(i, i + 3)}`, 0.25); }
  return out;
}

/**
 * Build the retriever.
 * @param {object} o { lexicon } the lexicon the question and the articles are read with
 * @returns a reader: rank({ query, candidates: [{ articleKey, texts }] }) → { articleKey, confidence, margin, ranked: [{ articleKey, score }] }
 */
export function localSparseRetriever({ lexicon = ACTIVE_LEXICON } = {}) {
  const cache = new WeakMap();
  const index = (candidates) => {
    let hit = cache.get(candidates); if (hit) return hit;
    const docs = candidates.map(c => ({ articleKey: c.articleKey, vectors: c.texts.map(t => terms(t, lexicon)) }));
    const df = new Map();
    for (const d of docs) { const seen = new Set(d.vectors.flatMap(v => [...v.keys()])); for (const t of seen) df.set(t, (df.get(t) ?? 0) + 1); }
    const idf = t => Math.log(1 + docs.length / (1 + (df.get(t) ?? 0)));
    hit = { docs, idf }; cache.set(candidates, hit); return hit;
  };
  const cosine = (a, b, idf) => {
    let dot = 0; let na = 0; let nb = 0;
    for (const [t, n] of a) { const w = n * idf(t); na += w * w; if (b.has(t)) dot += w * b.get(t) * idf(t); }
    for (const [t, n] of b) { const w = n * idf(t); nb += w * w; }
    return na && nb ? dot / Math.sqrt(na * nb) : 0;
  };
  return { name: 'local-sparse (TF-IDF over read words and letter trigrams; offline; not a neural embedding model)', external: false, kind: 'local_sparse',
    rank({ query, candidates }) {
      if (!candidates.length) return { articleKey: null, confidence: 0, margin: 0, ranked: [] };
      const { docs, idf } = index(candidates); const q = terms(query, lexicon);
      const ranked = docs.map(d => ({ articleKey: d.articleKey, score: +Math.max(0, ...d.vectors.map(v => cosine(q, v, idf))).toFixed(4) })).sort((x, y) => y.score - x.score || (x.articleKey < y.articleKey ? -1 : 1));
      return { articleKey: ranked[0].score > 0 ? ranked[0].articleKey : null, confidence: ranked[0].score, margin: +(ranked[0].score - (ranked[1]?.score ?? 0)).toFixed(4), ranked: ranked.slice(0, 5) };
    } };
}
