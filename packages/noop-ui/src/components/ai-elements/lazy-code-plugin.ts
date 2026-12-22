import type { CodeHighlighterPlugin } from "streamdown";

// Streamdown's Shiki plugin, loaded on the first code block so Shiki stays out of the initial bundle.
let loaded: CodeHighlighterPlugin | null = null;
let loading: Promise<CodeHighlighterPlugin> | null = null;
const load = () =>
  (loading ??= import("@streamdown/code").then(
    (m) => (loaded = m.code as unknown as CodeHighlighterPlugin)
  ));

export const lazyCodePlugin: CodeHighlighterPlugin = {
  name: "shiki",
  type: "code-highlighter",
  getSupportedLanguages: () => loaded?.getSupportedLanguages() ?? [],
  getThemes: () => loaded?.getThemes() ?? ["github-light", "github-dark"],
  supportsLanguage: (language) => loaded?.supportsLanguage(language) ?? true,
  highlight(options, callback) {
    if (loaded) return loaded.highlight(options, callback);
    if (callback) {
      void load().then((plugin) => {
        const result = plugin.highlight(options, callback);
        if (result) callback(result);
      });
    }
    return null;
  },
};
