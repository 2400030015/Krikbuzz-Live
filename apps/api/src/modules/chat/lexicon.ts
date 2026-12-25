/**
 * Words that are never published (plan §11.3). This file is a filter list and contains
 * offensive words on purpose. Whole words are compared, so "mishit", "class" or "cocktail"
 * are never caught. Judgement calls ("useless captain") are left to the AI.
 */

type Category = 'abuse' | 'hate' | 'sexual' | 'threat';

const WORDS: Record<Category, string> = {
  abuse: `
    shit shits shitty bullshit shithead bitch bitches bastard bastards asshole assholes arsehole
    dick dickhead dickheads wanker wankers twat motherfucker mofo stfu scumbag
    chutiya chutiye chutia chutya chootiya chootia chutiyap chutiyapa chut choot
    gandu gaandu gand gaand lund lauda lavda lawda laude lawde loda lode lodu
    bhosda bhosdi bhosdike bhosdika bhosadi bhosadike bsdk bkl mkc
    harami haramkhor haramzada haramzade kutiya kamina kamine kaminey tatti jhant jhaat jhaant chodu
    चूतिया चूतिये चुतिया चुतिये गांड गांडू गाण्ड गाण्डू लंड लण्ड लौड़ा लौड़े भोसड़ा भोसड़ी भोसड़ीके
    हरामी हरामखोर हरामज़ादा हरामज़ादे कुतिया कमीना कमीने झांट`,
  hate: `
    nigger niggers nigga niggas faggot faggots retard retards retarded paki pakis tranny`,
  sexual: `
    cunt cunts pussy whore whores slut sluts cocksucker blowjob porn porno rape rapist
    randi raand रंडी रण्डी`,
  threat: 'kys',
};

/** Found anywhere inside a word, because no ordinary word contains them. */
const STEMS: [RegExp, Category][] = [
  [/fuck|phuck|fuk(?:k?er|k?ing)|^fuk$|^fck/, 'abuse'],
  [/m[ae]+d[ae]*r ?ch?o+d/, 'abuse'],
  [/b(?:h?e+h*e*n|ah[ae]?n) ?ch?o+d/, 'abuse'],
  [/मादरचोद|(?:बहन|बहेन|भेन|बेहेन)चोद/, 'abuse'],
];

/** Insults and threats that depend on who they are aimed at. */
const INSULT =
  'idiots?|stupid|morons?|dumb|losers?|pathetic|worthless|trash|garbage|ugly|clowns?|kutt[ae]|gadh[ae]|suar|nikamm[ae]';
const PHRASES: [RegExp, Category][] = [
  [
    new RegExp(`\\b(?:you|u|ur|your|youre|tu|tum|tujhe|aap) (?:[a-z]+ ){0,3}(?:${INSULT})\\b`),
    'abuse',
  ],
  [new RegExp(`\\b(?:${INSULT}) (?:hai|ho) (?:tu|tum)\\b`), 'abuse'],
  [/\b(?:kill|hang|shoot) (?:yourself|urself|yourselves)\b/, 'threat'],
  [
    /\b(?:i|we)(?: am| m)? (?:will |ll |going to |gonna )?(?:kill|stab|rape|murder|beat|hurt|find) (?:you|u|your)\b/,
    'threat',
  ],
  [
    /\b(?:go|just) die\b|\bi hope (?:you|u) die\b|\bmar ja\b|\bmaar (?:dunga|daalunga|dalunga)\b/,
    'threat',
  ],
];

// prettier-ignore
const LOOKALIKES: Record<string, string> = {
  '@': 'a', $: 's', '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '!': 'i', '|': 'i',
  а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', у: 'y', х: 'x', к: 'k', і: 'i',
};

/** Lower case, without invisible characters or accents; Devanagari marks are kept. */
export const normalise = (text: string): string =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\p{Cf}/gu, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f\u093c]/g, '')
    .normalize('NFC')
    .replace(/\u093c/g, '');

const BLOCKED = new Map<string, Category>();
for (const [category, words] of Object.entries(WORDS) as [Category, string][]) {
  for (const w of words.split(/\s+/).filter(Boolean)) BLOCKED.set(normalise(w), category);
}
const LONG = [...BLOCKED].filter(([w]) => w.length >= 4);

const known = (word: string): Category | null =>
  BLOCKED.get(word) ?? STEMS.find(([re]) => re.test(word))?.[1] ?? null;

/** `fuuuck` and `asssshole`: long runs become two letters or one. */
const spellings = (w: string): string[] => [
  w,
  w.replace(/(.)\1{2,}/gu, '$1$1'),
  w.replace(/(.)\1+/gu, '$1'),
];

/** `sh1t` and `$hit` read as letters; a plain number stays a number. */
const readable = (chunk: string): string =>
  /\p{L}/u.test(chunk)
    ? chunk.replace(/[!|]+$/, '').replace(/[@$013457!|аеорсухкі]/g, (c) => LOOKALIKES[c] ?? c)
    : chunk;

/** The category of the first forbidden word or phrase, or null. */
export function findAbuse(text: string): Category | null {
  const chunks = normalise(text).split(/\s+/).map(readable);
  // Letters hidden behind a star: `f**k`, `ch*tiya`.
  for (const c of chunks) {
    const bare = c.replace(/^[^\p{L}*#]+|[^\p{L}*#]+$/gu, '');
    if (!/^\p{L}+[*#]+\p{L}+$/u.test(bare)) continue;
    const re = new RegExp(`^${bare.replace(/[*#]/g, '.')}$`, 'u');
    const hit = LONG.find(([w]) => re.test(w)) ?? (re.test('fuck') ? ['', 'abuse' as const] : null);
    if (hit) return hit[1];
  }
  const words = chunks.join(' ').match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  for (const w of words) {
    for (const s of spellings(w)) {
      const hit = known(s);
      if (hit !== null) return hit;
    }
  }
  // Letters written apart: `f u c k`, `f.u.c.k`.
  for (const run of words.join(' ').match(/(?:(?<= |^)\p{L}\p{M}*(?: |$)){3,}/gu) ?? []) {
    const joined = run.replace(/ /g, '');
    const hit = LONG.find(([w]) => joined.includes(w))?.[1] ?? known(joined);
    if (hit !== null) return hit;
  }
  const phrase = words.join(' ');
  // Two words that make one: `mother fucker` is caught above, `madar chod` here.
  const pair = STEMS.find(([re]) => re.test(phrase));
  return pair?.[1] ?? PHRASES.find(([re]) => re.test(phrase))?.[1] ?? null;
}

export const hasLink = (text: string): boolean =>
  /https?:|www\.|\b[\w-]{2,}\.(?:com|net|org|in|io|co|me|ru|xyz|info|live|link|ly|gg|tv|app|site|online)\b/i.test(
    text.normalize('NFKC'),
  );
