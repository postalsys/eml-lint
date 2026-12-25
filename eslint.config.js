import { defineConfig } from 'eslint/config';
import prettier from 'eslint-config-prettier';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const unusedVarsOptions = {
    varsIgnorePattern: '^_',
    argsIgnorePattern: '^_',
    caughtErrorsIgnorePattern: '^_'
};

export default defineConfig([
    {
        ignores: ['node_modules/**', 'coverage/**', 'dist/**', 'ee-dist/**', 'site/**', 'plan/**', '.npm-placeholder/**', '.rfc-cache/**', '.corpus/**']
    },
    {
        files: ['**/*.js', '**/*.cjs', '**/*.ts'],
        languageOptions: {
            ecmaVersion: 2022,
            sourceType: 'module',
            globals: { ...globals.node, ...globals.es2022 }
        },
        rules: {
            eqeqeq: 'error',
            'dot-notation': 'error',
            curly: 'error',
            'no-fallthrough': 'error',
            'no-unused-vars': ['error', unusedVarsOptions],
            'no-eval': 'error',
            radix: ['error', 'as-needed'],
            'no-empty': 'error',
            'no-duplicate-case': 'error',
            'no-empty-character-class': 'error',
            'no-sequences': 'error',
            'no-throw-literal': 'error',
            'no-useless-concat': 'error',
            yoda: 'error',
            'no-undef': 'error',
            'no-var': 'error',
            'prefer-const': 'error',
            'no-lonely-if': 'error',
            'arrow-body-style': ['error', 'as-needed'],
            'prefer-arrow-callback': 'error',
            'object-shorthand': 'error',
            'prefer-spread': 'error'
        }
    },
    {
        files: ['**/*.cjs'],
        languageOptions: {
            sourceType: 'commonjs'
        }
    },
    {
        files: ['**/*.ts'],
        extends: [tseslint.configs.recommended],
        rules: {
            // Handled by the TypeScript compiler
            'no-undef': 'off',
            // TypeScript-aware replacement for the base rule
            'no-unused-vars': 'off',
            '@typescript-eslint/no-unused-vars': ['error', unusedVarsOptions],
            // Control characters are the subject of several rules
            'no-control-regex': 'off'
        }
    },
    {
        // Text of a message is one character per byte here, and to JavaScript the byte 0xa0 is white space
        files: ['src/**/*.ts', 'web/inspect.ts'],
        rules: {
            'no-restricted-syntax': [
                'error',
                {
                    selector: 'CallExpression > MemberExpression[property.name=/^trim(Start|End)?$/]',
                    message: 'Use trim() of reader/source, this one cuts UTF-8 characters.'
                },
                { selector: 'Literal[regex.pattern=/\\\\s(?!\\\\S)/]', message: 'Use [ \\t\\r\\n], \\s matches a byte of UTF-8 characters.' }
            ]
        }
    },
    prettier
]);
