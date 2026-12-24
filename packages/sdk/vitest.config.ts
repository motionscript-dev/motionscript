import { defineConfig } from 'vitest/config';
import { resolve } from 'path';

export default defineConfig({
    resolve: {
        alias: {
            '@': resolve(__dirname, './src'),
        },
    },
    test: {
        include: ['src/**/*.test.ts', 'tests/**/*.test.ts'],
        // Besides the Theme format (`src/theme/`), this package is re-export files. Its versions test checks what
        // each `/v1` and `/v2` path hands out; what the names are is core's to test (`src/sdk/tests/versions.test.ts`).
        environment: 'node',
    },
});
