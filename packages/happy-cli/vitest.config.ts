import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

export default defineConfig({
    test: {
        globals: false,
        environment: 'node',
        globalSetup: ['./src/test-setup.ts'],
        projects: [
            {
                extends: true,
                test: {
                    name: 'unit',
                    include: ['src/**/*.test.ts'],
                    exclude: ['src/**/*.integration.test.ts'],
                    // B-657: drop the managed-session env an agent's shell inherits.
                    setupFiles: ['./src/testing/unit.setup.ts'],
                    sequence: {
                        groupOrder: 0,
                    },
                },
            },
            {
                extends: true,
                test: {
                    name: 'integration-empty',
                    fileParallelism: false,
                    hookTimeout: 120_000,
                    maxWorkers: 1,
                    minWorkers: 1,
                    testTimeout: 60_000,
                    include: [
                        'src/claude/claude.integration.test.ts',
                        'src/codex/codex.integration.test.ts',
                        'src/pi/piRpc.integration.test.ts',
                        'src/sandbox/network.integration.test.ts',
                        'src/terminal/webTerminal.tracker.integration.test.ts',
                        // B-121: the control-mode channel end to end (private tmux
                        // socket via src/testing/isolatedTmux.ts, like the tracker test).
                        'src/terminal/webTerminal.v2.integration.test.ts',
                    ],
                    setupFiles: ['./src/testing/integration.setup.empty.ts'],
                    sequence: {
                        groupOrder: 1,
                    },
                },
            },
            {
                extends: true,
                test: {
                    name: 'integration-plan-mode',
                    fileParallelism: false,
                    hookTimeout: 120_000,
                    maxWorkers: 1,
                    minWorkers: 1,
                    testTimeout: 180_000,
                    include: [
                        'src/claude/planMode.integration.test.ts',
                    ],
                    sequence: {
                        groupOrder: 1,
                    },
                },
            },
            {
                extends: true,
                test: {
                    name: 'integration-authenticated',
                    fileParallelism: false,
                    hookTimeout: 120_000,
                    maxWorkers: 1,
                    minWorkers: 1,
                    testTimeout: 60_000,
                    include: [
                        'src/daemon/daemon.integration.test.ts',
                        'src/openclaw/openclaw.integration.test.ts',
                    ],
                    setupFiles: ['./src/testing/integration.setup.authenticated.ts'],
                    sequence: {
                        groupOrder: 2,
                    },
                },
            },
        ],
        coverage: {
            provider: 'v8',
            reporter: ['text', 'json', 'html'],
            exclude: [
                'node_modules/**',
                'dist/**',
                '**/*.d.ts',
                '**/*.config.*',
                '**/mockData/**',
            ],
        },
    },
    resolve: {
        alias: {
            '@': resolve('./src'),
        },
    },
})
