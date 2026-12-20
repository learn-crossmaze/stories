// Lint: what TypeScript can't check. The React hooks rules catch stale or looping effects (a hook's missing
// dependency, a hook called conditionally); TypeScript already reports unused code and type errors, so those
// aren't repeated here. Run with `npm run lint`; CI runs it on every pull request.
//
// A security scan runs in the same step (docs/DECISIONS.md D26): regular expressions that can hang the server or the
// page on a crafted input, eval, code loaded by a computed name, weak random bytes, unchecked Buffer reads, and HTML
// put into the page from text that might not be escaped. Left out on purpose: the rules that flag every obj[key],
// every file path and every RegExp built from a variable (noise here, where inputs are checked by zod schemas and the
// paths are our own).
import noUnsanitized from 'eslint-plugin-no-unsanitized';
import reactHooks from 'eslint-plugin-react-hooks';
import regexp from 'eslint-plugin-regexp';
import security from 'eslint-plugin-security';
import tseslint from 'typescript-eslint';

/** Everything that is linted: the code that ships, its tests and the tools. */
const ALL = ['apps/web/src/**/*.{ts,tsx}', 'apps/site/src/**/*.ts', 'functions/src/**/*.ts', 'functions/test/**/*.ts', 'tools/**/*.mjs'];

export default tseslint.config(
  {
    ignores: ['**/node_modules/**', '**/dist/**', 'functions/lib/**', 'apps/web/src/generated/**', 'apps/site/public/**'],
  },
  {
    linterOptions: { reportUnusedDisableDirectives: 'error' },
  },
  {
    files: ALL,
    languageOptions: { parser: tseslint.parser },
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
    },
  },
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
    },
  },
  // Regular expressions: the recommended set finds patterns that match more or less than they seem to, and the ones
  // that backtrack without end on a crafted input (a request that keeps a function or the page busy).
  { ...regexp.configs['flat/recommended'], files: ALL },
  {
    files: ALL,
    plugins: { security },
    rules: {
      'security/detect-unsafe-regex': 'error',
      'security/detect-eval-with-expression': 'error',
      'security/detect-non-literal-require': 'error',
      'security/detect-buffer-noassert': 'error',
      'security/detect-pseudoRandomBytes': 'error',
    },
  },
  // HTML put into the page (innerHTML, outerHTML, insertAdjacentHTML, document.write, and React's
  // dangerouslySetInnerHTML) only from escaped or fixed text. The few places that build HTML escape every value they
  // insert and say so in the comment that allows the line. Tests are left out: they build pages from fixed fixtures.
  {
    ...noUnsanitized.configs.recommended,
    files: ['apps/web/src/**/*.{ts,tsx}', 'apps/site/src/**/*.ts'],
    ignores: ['**/test/**', '**/*.test.{ts,tsx}'],
  },
  {
    files: ['apps/web/src/**/*.tsx'],
    ignores: ['**/test/**', '**/*.test.tsx'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
          message: 'dangerouslySetInnerHTML puts raw HTML in the page: render elements instead, or escape every value and say so in the comment that allows it.',
        },
      ],
    },
  },
);
