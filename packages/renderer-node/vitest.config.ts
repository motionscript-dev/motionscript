import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        environment: 'node',
        include: ['src/**/*.test.ts'],
        // The addon's GPU device is per thread and one per process is plenty.
        fileParallelism: false,
        testTimeout: 30_000,
    },
});
