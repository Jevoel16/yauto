// PreToolUse hook for the overnight agents: they make videos, they don't queue or publish them.
import { pathToFileURL } from 'node:url';

const AGENTS = ['story-writer', 'video-animator', 'video-checker'];

const RULES: [RegExp, string][] = [
  [/(^|[\s"'`=/\\])queue([/\\\s"'`]|$)/i, 'the upload queue'],
  [/\bcli\.(ts|js)\b|\bnpm(\.cmd)?\s+(run|start)\b/i, "yauto's own commands"],
  [/\bgit\s/i, 'git'],
];

// Only the command or path is checked, never the text being written, so a story can mention a queue.
export function blockedReason(input: { command?: string; file_path?: string } = {}): string | null {
  const target = input.command ?? input.file_path ?? '';
  const rule = RULES.find(([pattern]) => pattern.test(target));
  return rule ? `Overnight agents can't use ${rule[1]}. That waits for the user's approval.` : null;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  // The hook runs for every session in this project. The user's own session has no agent_type.
  const { agent_type: agent, tool_input: input } = JSON.parse(text);
  const reason = AGENTS.includes(agent) ? blockedReason(input) : null;
  if (reason) {
    console.error(reason);
    process.exitCode = 2;
  }
}
