import { defineConfig } from 'vitest/config';
import path from 'path';

/**
 * Vitest configuration for TronRelic single-package architecture.
 *
 * This config provides path alias resolution matching tsconfig.json
 * and includes tests from all source directories.
 *
 * Running tests:
 * - `npm test`: Runs all core tests
 * - `npm run test:plugins`: Runs tests in each plugin directory
 */
export default defineConfig({
    test: {
        environment: 'node',
        include: [
            'src/**/__tests__/**/*.test.ts',
            'src/**/tests/**/*.test.ts',
            'scripts/**/__tests__/**/*.test.mjs'
        ],
        exclude: [
            'node_modules',
            'dist',
            '.next',
            'src/frontend/.next',
            'src/plugins/**',
            '**/*.d.ts'
        ],
        testTimeout: 90_000,
        hookTimeout: 90_000,
        reporters: 'default',
        env: {
            NODE_ENV: 'test',
            MONGODB_URI: 'mongodb://localhost:27017/test',
            REDIS_URL: 'redis://localhost:6379'
        }
    },
    resolve: {
        alias: {
            '@/types': path.resolve(__dirname, 'packages/types/src'),
            '@/shared': path.resolve(__dirname, 'src/shared'),
            '@/backend': path.resolve(__dirname, 'src/backend'),
            '@/frontend': path.resolve(__dirname, 'src/frontend'),
            '@/plugins': path.resolve(__dirname, 'src/plugins'),
            // The 'server-only' and 'client-only' markers exist to fail a
            // Next.js build that crosses the server/client boundary. Next.js
            // resolves them to its own compiled copies, so they are not
            // dependencies here; tests resolve them to the no-op copies, the
            // way Next.js does on the side where each import is allowed.
            'server-only': path.resolve(__dirname, 'node_modules/next/dist/compiled/server-only/empty.js'),
            'client-only': path.resolve(__dirname, 'node_modules/next/dist/compiled/client-only/index.js')
        }
    }
});
