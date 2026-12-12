// Explicit rollback switch for installations that need to restore legacy execution.
export const legacyTalosEnabled = () => process.env.TALOS_LEGACY_EXECUTION === '1';
export const TALOS_RETIRED = 'Talos is retired. Copy the Markdown plan from Hestia into a separate Codex session.';
