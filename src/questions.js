// Questions about expressjs/express at tag v5.1.0 (see bin/corpus.js), with answer keys checked by
// hand against that tag. An answer passes when every key matches (case-insensitive).
export const QUESTIONS = [
  {
    id: 'query-parser',
    question: "In this repository, what is the default value of the 'query parser' setting, and in which file is that default set?",
    keys: [/\bsimple\b/i, /application\.js/i],
  },
  {
    id: 'trust-proxy',
    question: "Which function turns the 'trust proxy' setting value into a function, and in which file is it defined?",
    keys: [/compileTrust/i, /utils\.js/i],
  },
  {
    id: 'etag-fn',
    question: 'When res.send generates an ETag, which app setting does it read to get the ETag function? Name the setting and the file.',
    keys: [/etag fn/i, /response\.js/i],
  },
  {
    id: 'subdomain-offset',
    question: "What is the default 'subdomain offset', and which file reads it to compute req.subdomains?",
    keys: [/\b2\b/, /request\.js/i],
  },
  {
    id: 'jsonp-name',
    question: 'What query parameter name does res.jsonp read the callback from by default, and in which file is that default set?',
    keys: [/\bcallback\b/i, /application\.js/i],
  },
  {
    id: 'powered-by',
    question: 'Which response header does an Express app add by default, and which file adds it when handling a request?',
    keys: [/x-powered-by/i, /application\.js/i],
  },
];

// Models often print non-breaking hyphens (U+2011) and other dash forms inside identifiers.
const normalize = (s) => s.replace(/[\u2010-\u2015\u2212]/g, '-');

export function grade(question, answer) {
  if (!answer) return false;
  const a = normalize(answer);
  return question.keys.every((re) => re.test(a));
}
