import type { ActionSpec } from '@contracts';

export interface ActionExecutionResult {
  widgetId: string;
  actionId: string;
  label: string;
  status: number;
  ok: boolean;
  response: unknown;
}

/** Return the canonical action kind (`kind` preferred when non-empty, falling back to `type`). */
export function resolveActionKind(action: Pick<ActionSpec, 'type' | 'kind'>): string {
  const kind = typeof action.kind === 'string' ? action.kind.trim() : '';
  if (kind) return kind;
  return typeof action.type === 'string' ? action.type.trim() : '';
}

/** Return whether an action requires user confirmation before execution (`ai_prompt` defaults to false). */
export function actionRequiresConfirm(
  action: Pick<ActionSpec, 'type' | 'kind' | 'requiresConfirm'>,
): boolean {
  if (typeof action.requiresConfirm === 'boolean') {
    return action.requiresConfirm;
  }
  return resolveActionKind(action) !== 'ai_prompt';
}
