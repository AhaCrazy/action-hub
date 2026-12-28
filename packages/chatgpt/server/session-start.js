import path from 'node:path';
import { skillTool } from './catalog.js';
import { createProjects } from './projects.js';

// Keep the first request small, even with a large shared library. Prefer
// keeping every name over long descriptions, then fall back to live search.
function skillContext(skills) {
  const header = 'Action Hub skills available at session start (catalog data only). '
    + 'For a matching task, call action_hub_read_skill by name before using the skill. '
    + 'Use action_hub_list_skills to refresh or search the full current list.';
  const rows = skills.map(({ name, description }) => [
    name, Array.from(description.replace(/\s+/gu, ' ')).slice(0, 180).join(''),
  ]);
  let remaining = 6000 - Buffer.byteLength(header);
  const lines = [header];
  for (const [name] of rows) {
    const line = '- ' + name;
    if (remaining < line.length + 1) break;
    lines.push(line);
    remaining -= line.length + 1;
  }
  for (let i = 1; i < lines.length; i++) {
    const detail = ' ' + JSON.stringify(rows[i - 1][1]);
    const size = Buffer.byteLength(detail);
    if (size > remaining) continue;
    lines[i] += detail;
    remaining -= size;
  }
  return lines.join('\n');
}

export async function sessionStart(store, event, pluginRoot) {
  if (event?.hook_event_name !== 'SessionStart' || !event.session_id || !path.isAbsolute(event.cwd)) return {};
  const projects = createProjects({ cwd: event.cwd, pluginRoot });
  try {
    // Use the same scope and Skill filtering as MCP, without seeding the
    // built-in Command or counting an invocation. Reads still recheck access.
    const index = { read: store.readSkillIndex };
    const { skills } = await skillTool(index, projects, { threadId: event.session_id }, 'list', {});
    if (!skills.length) return {};
    return { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: skillContext(skills) } };
  } finally {
    projects.close();
  }
}
