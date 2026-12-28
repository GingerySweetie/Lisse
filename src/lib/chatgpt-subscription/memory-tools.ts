const MEMORY_TOOL_NAMES = new Set([
  'remember',
  'recall',
  'update_memory',
  'forget_memory',
  'correct_memory',
  'search_memory',
  'link_memory',
  'archive_memory',
]);

export function subscriptionMemoryTools<T extends { def: { name: string } }>(
  tools: T[],
): T[] {
  return tools.filter((tool) => MEMORY_TOOL_NAMES.has(tool.def.name));
}
