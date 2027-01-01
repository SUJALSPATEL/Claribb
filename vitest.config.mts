import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
    resolve: {
        alias: {
            '@': fileURLToPath(new URL('./src', import.meta.url)),
            // Provided by Next.js itself; it only guards against imports from browser code
            'server-only': fileURLToPath(new URL('./node_modules/next/dist/compiled/server-only/empty.js', import.meta.url)),
        },
    },
    test: {
        environment: 'node',
        include: ['tests/**/*.test.ts'],
        // Fake values so modules can load. Tests never reach a real service.
        env: {
            NEXT_PUBLIC_SUPABASE_URL: 'http://supabase.test',
            NEXT_PUBLIC_SUPABASE_ANON_KEY: 'test-anon-key',
            SUPABASE_SERVICE_ROLE_KEY: 'test-service-key',
            GROQ_API_KEY: 'test-groq-key',
            COHERE_API_KEY: 'test-cohere-key',
        },
        hookTimeout: 60_000,
        testTimeout: 20_000,
    },
});
