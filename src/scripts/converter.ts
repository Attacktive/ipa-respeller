import { symbolByIpa } from './mappings';
import { parseIpa } from './parser';
import { findSyllableBoundaries } from './syllabifier';
import type { ParsedToken, PhonemeToken } from './parser';

const convertToken = (token: PhonemeToken) => {
	const symbol = symbolByIpa.get(token.ipa);
	if (symbol === undefined) {
		throw Error(`Token "${token.ipa}" has no mapping!`);
	}

	return symbol.canonicalRespelling;
};

/** Remove parentheses whose contents disappeared during IPA parsing, including nested empty groups. */
const removeEmptyOptionalGroups = (tokens: ParsedToken[]) => {
	const normalized: ParsedToken[] = [];

	for (const token of tokens) {
		const previous = normalized.at(-1);
		if (token.kind === 'optional' && token.boundary === 'end' && previous?.kind === 'optional' && previous.boundary === 'start') {
			normalized.pop();
			continue;
		}

		normalized.push(token);
	}

	return normalized;
};

const isSyllabicConsonant = (token: ParsedToken | undefined) => token?.kind === 'phoneme' && token.syllabic === true && symbolByIpa.get(token.ipa)?.category !== 'vowel';

const PRICE_CODA_SPELLINGS = new Map([
	['t', 'ight'],
	['d', 'ide'],
	['n', 'ine'],
	['m', 'ime'],
	['p', 'ipe'],
	['f', 'ife'],
	['v', 'ive'],
	['z', 'ize'],
	['s', 'ice'],
	['l', 'ile'],
	['k', 'ike'],
	['nd', 'ined'],
	['ld', 'iled']
]);

const PRICE_CODA_OVERRIDES = new Map([
	['w:t', 'hite'],
	['wh:t', 'ite'],
	['g:d', 'uide'],
	['f:d', 'ied'],
	['t:d', 'ied'],
	['d:d', 'ied'],
	['tr:d', 'ied'],
	['fr:d', 'ied'],
	['cr:d', 'ied'],
	['ch:ld', 'ild'],
	['m:ld', 'ild'],
	['w:ld', 'ild'],
	['st:ld', 'yled']
]);

const PRICE_OPEN_SPELLINGS = new Map([
	['h', 'igh'],
	['l', 'ie'],
	['r', 'ye'],
	['s', 'igh'],
	['t', 'ie'],
	['d', 'ie'],
	['f', 'ie'],
	['n', 'igh'],
	['w', 'ye'],
	['g', 'uy'],
	['p', 'ie'],
	['kw', 'ye'],
	['ch', 'ai']
]);

type SyllablePart = PhonemeToken | '(' | ')';

const canStartRhoticSequence = (token: PhonemeToken) => token.ipa === 'aɪ' || (token.syllabic !== false && (token.ipa === 'ɛ' || token.ipa === 'ɪ'));

/** Only PRICE can absorb a rhotic schwa across a period or with explicit syllabicity. */
const findRhoticSchwaIndex = (tokens: ParsedToken[], vowelIndex: number, isPrice: boolean) => {
	let index = vowelIndex + 1;
	const next = tokens[index];
	if (isPrice && next?.kind === 'boundary' && next.separator === '.') {
		index++;
	}

	const rhotic = tokens[index];
	if (rhotic?.kind === 'phoneme' && rhotic.ipa === 'ɚ' && (isPrice || rhotic.syllabic !== true)) {
		return index;
	}

	return undefined;
};

const isVowelNucleus = (token: ParsedToken | undefined) => token?.kind === 'phoneme' && token.syllabic !== false && symbolByIpa.get(token.ipa)?.category === 'vowel';

const startsWithROnset = (tokens: ParsedToken[], onsetIndex: number) => {
	if (tokens[onsetIndex]?.kind === 'stress') {
		onsetIndex++;
	}

	const onset = tokens[onsetIndex];

	return onset?.kind === 'phoneme' && (onset.ipa === 'r' || onset.ipa === 'ɹ') && onset.syllabic !== true && isVowelNucleus(tokens[onsetIndex + 1]);
};

const isNonSyllabicSquareBeforeROnset = (tokens: ParsedToken[], index: number) => {
	const vowel = tokens[index];
	if (vowel.kind !== 'phoneme' || vowel.ipa !== 'ɛ' || vowel.syllabic === false) {
		return false;
	}

	const schwa = tokens[index + 1];

	return schwa?.kind === 'phoneme' && schwa.ipa === 'ə' && schwa.syllabic === false && tokens[index + 2]?.kind === 'boundary' && startsWithROnset(tokens, index + 3);
};

/** Check the first segment because the ŋk chunk as a whole is classified as a stop. */
const startsWithNasal = (token: ParsedToken | undefined) => token?.kind === 'phoneme' && symbolByIpa.get(token.ipa[0])?.category === 'nasal';

const normalizeVowels = (tokens: ParsedToken[]) => {
	const normalized: ParsedToken[] = [];

	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i];
		if (token.kind === 'phoneme' && token.ipa === 'ɛ̃' && startsWithNasal(tokens[i + 1])) {
			normalized.push({ ...token, ipa: 'ɛ' });
			continue;
		}

		if (isNonSyllabicSquareBeforeROnset(tokens, i)) {
			normalized.push(token);
			i++;
			continue;
		}

		if (token.kind === 'phoneme' && canStartRhoticSequence(token)) {
			const rhoticIndex = findRhoticSchwaIndex(tokens, i, token.ipa === 'aɪ');
			if (rhoticIndex !== undefined) {
				normalized.push({ ...token, ipa: `${token.ipa}ər` });
				i = rhoticIndex;
				continue;
			}
		}

		normalized.push(token);
	}

	return normalized;
};

/** Treat safe IPA consonant aliases as their canonical spellings for PRICE-coda matching. */
const normalizePriceCodaPhoneme = (part: PhonemeToken) => {
	const symbol = symbolByIpa.get(part.ipa);
	if (symbol?.support === 'safe-alias') {
		return symbol.canonicalRespelling;
	}

	return part.ipa;
};

/** Returns a full PRICE-vowel rime when all remaining phonemes form a supported coda. */
const renderPriceCoda = (onset: string, tail: SyllablePart[]) => {
	if (tail.length === 0 || !tail.every((part): part is PhonemeToken => typeof part !== 'string')) {
		return undefined;
	}

	const coda = tail.map(normalizePriceCodaPhoneme).join('');
	const spelling = PRICE_CODA_SPELLINGS.get(coda);
	if (spelling === undefined) {
		return undefined;
	}

	return PRICE_CODA_OVERRIDES.get(`${onset}:${coda}`) ?? spelling;
};

interface PriceSpelling {
	text: string;
	consumesCoda: boolean;
}

/** Resolves the PRICE vowel without adding branches to the syllable renderer. */
const renderPriceVowel = (onset: string, tail: SyllablePart[]): PriceSpelling => {
	const codaSpelling = renderPriceCoda(onset, tail);
	if (codaSpelling !== undefined) {
		return { text: codaSpelling, consumesCoda: true };
	}

	if (onset.length > 0 && tail.length === 0) {
		return { text: PRICE_OPEN_SPELLINGS.get(onset) ?? 'y', consumesCoda: false };
	}

	return { text: 'eye', consumesCoda: false };
};

const renderPhoneme = (token: PhonemeToken) => {
	if (isSyllabicConsonant(token)) {
		return `uh${convertToken(token)}`;
	}

	return convertToken(token);
};

/** Choose conventional, readable PRICE-vowel spellings instead of concatenating eye. */
const renderSyllable = (parts: SyllablePart[]) => {
	let rendered = '';

	for (let i = 0; i < parts.length; i++) {
		const part = parts[i];
		if (typeof part === 'string') {
			rendered += part;
			continue;
		}

		if (part.ipa === 'aɪ') {
			const spelling = renderPriceVowel(rendered, parts.slice(i + 1));
			rendered += spelling.text;
			if (spelling.consumesCoda) {
				break;
			}

			continue;
		}

		rendered += renderPhoneme(part);
	}

	return rendered;
};

const stressSeparatesVowels = (tokens: ParsedToken[], index: number) => {
	if (!isVowelNucleus(tokens[index + 1])) {
		return false;
	}

	// A nucleus can end in one or more non-syllabic vowel components.
	for (let i = index - 1; i >= 0; i--) {
		const previous = tokens[i];
		if (previous.kind !== 'phoneme' || symbolByIpa.get(previous.ipa)?.category !== 'vowel') {
			return false;
		}

		if (previous.syllabic !== false) {
			return true;
		}
	}

	return false;
};

const OPTIONAL_DELIMITERS = {
	start: '(',
	end: ')'
} as const;

const convert = (ipa: string) => {
	const tokens = normalizeVowels(removeEmptyOptionalGroups(parseIpa(ipa)));
	const syllableBoundaries = findSyllableBoundaries(tokens);
	const result: string[] = [];
	let currentSyllable: SyllablePart[] = [];
	let pendingStress = false;

	const flushSyllable = () => {
		if (currentSyllable.length === 0) {
			return;
		}

		const syllableText = renderSyllable(currentSyllable);
		if (pendingStress) {
			result.push(syllableText.toUpperCase());
		} else {
			result.push(syllableText);
		}

		pendingStress = false;
		currentSyllable = [];
	};

	for (let i = 0; i < tokens.length; i++) {
		if (syllableBoundaries.has(i)) {
			flushSyllable();
		}

		const token = tokens[i];
		switch (token.kind) {
			case 'phoneme':
				currentSyllable.push(token);
				break;
			case 'optional':
				currentSyllable.push(OPTIONAL_DELIMITERS[token.boundary]);
				break;
			case 'stress':
				flushSyllable();
				if (stressSeparatesVowels(tokens, i)) {
					result.push(' ');
				}

				pendingStress = token.level === 'primary';
				break;
			case 'boundary':
				flushSyllable();
				if (!isSyllabicConsonant(tokens[i + 1])) {
					result.push(' ');
				}

				break;
			case 'literal':
				flushSyllable();
				result.push(token.value);
				break;
		}
	}

	flushSyllable();

	return result.join('');
};

export { convert };
