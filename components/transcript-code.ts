import { code } from "@streamdown/code";
import { createHighlighter, type TokensResult } from "shiki";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import type { CodeHighlighterPlugin } from "streamdown";
import { codeLanguage, lineTimeLimit } from "@/components/code-highlighting";

// @streamdown/code has no option for Shiki's per-line time limit, which cuts a
// line short without saying so (see lineTimeLimit). Its cache then keeps the
// wrong colors. Same highlighter, themes and caching here, with our limit.
const engine = createJavaScriptRegexEngine({ forgiving: true });
const [light, dark] = code.getThemes() as ["github-light", "github-dark"];
const highlighters = new Map<string, ReturnType<typeof createHighlighter>>();
const results = new Map<string, TokensResult>();
const waiting = new Map<string, Set<(result: TokensResult) => void>>();

export const transcriptCode = {
	...code,
	highlight({ code: text, language }: { code: string; language: string }, callback?: (result: TokensResult) => void) {
		const lang = codeLanguage(language), key = `${lang}\n${text}`;
		const cached = results.get(key);
		if (cached) return cached;
		const callbacks = waiting.get(key);
		if (callbacks) { if (callback) callbacks.add(callback); return null; }
		waiting.set(key, new Set(callback ? [callback] : []));
		let highlighter = highlighters.get(lang);
		if (!highlighter) highlighters.set(lang, highlighter = createHighlighter({ themes: [light, dark], langs: [lang], engine }));
		void highlighter.then(value => {
			const result = value.codeToTokens(text, { lang, themes: { light, dark }, tokenizeTimeLimit: lineTimeLimit(text) });
			results.set(key, result);
			for (const done of waiting.get(key) ?? []) done(result);
		}).catch(error => {
			highlighters.delete(lang);
			console.error("Code highlighting failed:", error);
		}).finally(() => waiting.delete(key));
		return null;
	},
} as unknown as CodeHighlighterPlugin;
