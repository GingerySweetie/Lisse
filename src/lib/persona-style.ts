/**
 * Writing style follows the persona when one has been chosen for her.
 * Personas that have never had a style set still use the global default,
 * so existing chats don't all go blank. An explicit null means this
 * persona speaks with no style block.
 */
export function styleIdForPersona(
  persona: { styleId?: string | null } | null | undefined,
  fallback: string | null | undefined,
): string | null {
  if (persona && Object.prototype.hasOwnProperty.call(persona, 'styleId')) {
    return persona.styleId || null;
  }
  return fallback ?? null;
}
