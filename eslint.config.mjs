// Lint: what TypeScript can't check. The React hooks rules catch stale or looping effects (a hook's missing
// dependency, a hook called conditionally); TypeScript already reports unused code and type errors, so those
// aren't repeated here. Run with `npm run lint`; CI runs it on every pull request.
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['**/node_modules/**', '**/dist/**', 'functions/lib/**', 'apps/web/src/generated/**', 'apps/site/public/**'],
  },
  {
    linterOptions: { reportUnusedDisableDirectives: 'error' },
  },
  {
    files: ['apps/web/src/**/*.{ts,tsx}', 'apps/site/src/**/*.ts', 'functions/src/**/*.ts', 'functions/test/**/*.ts', 'tools/**/*.mjs'],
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
);
