import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        environment: 'node',
        include: ['src/**/*.test.ts'],
        // The render cases share one GPU device per process with each other.
        fileParallelism: false,
        testTimeout: 60_000,
    },
});
