// Exercise both merge paths together in disposable projects only.
export const mergeGuards = [
  { event: 'PreToolUse', script: 'hook-bash.mjs', fixture: 'bash' },
  { event: 'PreToolUse', script: 'hook-mcp-github.mjs', fixture: 'github', additionalFixtures: ['plugin-github'] },
];
