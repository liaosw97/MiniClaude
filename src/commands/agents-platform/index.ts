import type { Command } from '../../types/command.js';

/**
 * Agents-platform command module (ANT-only).
 *
 * Loaded conditionally from src/commands.ts only when `USER_TYPE === 'ant'`
 * (build-time --define'd); dead-code-eliminated from external builds. The
 * default export is the array of platform commands registered alongside the
 * standard command set.
 */
const agentsPlatformCommands: Command[] = [];

export default agentsPlatformCommands;
