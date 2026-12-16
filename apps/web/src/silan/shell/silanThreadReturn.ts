import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanConversationId } from "@t3tools/contracts/silan/domain";

export interface SilanConversationScrollSnapshot {
  readonly scrollTop: number;
  readonly followBottom: boolean;
}

export function silanConversationScrollKey(
  environmentId: EnvironmentId,
  conversationId: SilanConversationId | null | undefined,
): string {
  return `${environmentId}:${conversationId ?? "__draft__"}`;
}

const silanConversationScrollByKey = new Map<string, SilanConversationScrollSnapshot>();

export function saveSilanConversationScroll(
  environmentId: EnvironmentId,
  conversationId: SilanConversationId | null | undefined,
  snapshot: SilanConversationScrollSnapshot,
): void {
  silanConversationScrollByKey.set(
    silanConversationScrollKey(environmentId, conversationId),
    snapshot,
  );
}

export function readSilanConversationScroll(
  environmentId: EnvironmentId,
  conversationId: SilanConversationId | null | undefined,
): SilanConversationScrollSnapshot | undefined {
  return silanConversationScrollByKey.get(
    silanConversationScrollKey(environmentId, conversationId),
  );
}
