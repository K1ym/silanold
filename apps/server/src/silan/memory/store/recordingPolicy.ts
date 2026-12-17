import type { SilanConversationId, SilanInferenceCategory } from "@t3tools/contracts/silan/domain";
import {
  SILAN_MEMORY_RECORDING_KEYS,
  SILAN_MEMORY_TAGS_MAX,
  type SilanMemoryOffLimitsCategory,
} from "@t3tools/contracts/silan/memory";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import { SilanMemoryStoreError, type SilanMemoryOwner } from "./types.ts";

export const FICTION_TAG = "fictional";

export function markFiction(tags: ReadonlyArray<string> | undefined) {
  return [...new Set([FICTION_TAG, ...(tags ?? [])])].slice(0, SILAN_MEMORY_TAGS_MAX);
}

const fiction =
  /\b(?:fiction(?:al)?|role[ -]?play(?:ing)?|world[ -]?building|pretend|hypothetical(?:ly)?|imaginary|my character|in character|in this scenario|what if i (?:were|was)|suppose i (?:were|was)|in (?:my|our|the) (?:novel|story)|imagine (?:that )?(?:i|we) (?:am|are|were))\b|虚构|扮演|世界观设定|人物设定|我的角色|人设|剧本中|小说里|小说中|假设我|假如我|如果我是|架空世界/iu;
const categories = {
  health:
    /\b(?:health|medical|diagnos\w*|medications?|prescriptions?|diabet\w*|cancer|therapy|depression|anxiety|pregnan\w*|allerg\w*)\b|健康|医疗|病史|确诊|服药|过敏|糖尿病|抑郁|怀孕|血压|疾病/iu,
  finance:
    /\b(?:financ\w*|salary|income|budget|debt|mortgage|bank(?:ing)?|credit card|investments?|savings?)\b|财务|金融|薪资|工资|收入|存款|预算|负债|银行|信用卡|投资/iu,
  credentials:
    /\b(?:passwords?|passcodes?|credentials?|api[ _-]?keys?|access[ _-]?tokens?|private keys?|secret keys?|pins?)\b|密码|密钥|凭据|令牌|验证码/iu,
  intimate:
    /\b(?:intima\w*|sex(?:ual\w*)?|relationships?|dating|affairs?|romantic|boyfriend|girlfriend)\b|亲密|性取向|性生活|恋爱|伴侣|私生活|感情/iu,
};

export const checkAutomaticRecording = Effect.fn("SilanMemoryStore.checkAutomaticRecording")(
  function* (
    sql: SqlClient.SqlClient,
    owner: SilanMemoryOwner,
    conversationId: SilanConversationId | null,
    text: string,
    category?: SilanInferenceCategory,
    configuredOffLimits?: ReadonlyArray<SilanMemoryOffLimitsCategory>,
  ) {
    const normalized = text.normalize("NFKC");
    const keys: string[] = [SILAN_MEMORY_RECORDING_KEYS.conversation];
    const matchedOffLimits = new Set<SilanMemoryOffLimitsCategory>();
    if (category) keys.push(`inference:${category}`);
    for (const key of Object.keys(categories) as (keyof typeof categories)[]) {
      const inferred = key === "finance" ? "finances" : key === "intimate" ? "relationship" : key;
      if (category === inferred || categories[key].test(normalized)) {
        matchedOffLimits.add(key);
        keys.push(SILAN_MEMORY_RECORDING_KEYS[key], `inference:${inferred}`);
      }
    }
    if (
      configuredOffLimits &&
      configuredOffLimits.some((offLimitsCategory) => matchedOffLimits.has(offLimitsCategory))
    ) {
      return yield* new SilanMemoryStoreError({ reason: "recordingBlocked" });
    }
    const [blocked] = yield* sql`
    SELECT 1 FROM silan_memory_suppressions
    WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
      AND mode = 'block' AND rule_key IN ${sql.in(keys)}
      AND (scope_kind = 'global' OR (scope_kind = 'conversation' AND scope_id = ${conversationId}))
    LIMIT 1
  `.pipe(Effect.orDie);
    if (blocked) return yield* new SilanMemoryStoreError({ reason: "recordingBlocked" });
    if (fiction.test(normalized)) return true;
    if (!conversationId) return false;
    // Follow-up turns often omit the roleplay setup.
    const recent = yield* sql<{ readonly content: string }>`
      SELECT substr(content, 1, 2048) AS content FROM silan_conversation_messages
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
        AND conversation_id = ${conversationId} AND lifecycle = 'active'
      ORDER BY ordinal DESC LIMIT 6
    `.pipe(Effect.orDie);
    return recent.some((row) => fiction.test(row.content));
  },
);
