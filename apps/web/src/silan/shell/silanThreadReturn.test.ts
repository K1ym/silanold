import { EnvironmentId } from "@t3tools/contracts";
import { SilanConversationId } from "@t3tools/contracts/silan/domain";
import { describe, expect, it } from "vite-plus/test";

import { silanConversationScrollKey } from "./silanThreadReturn";

const ENV_ID = EnvironmentId.make("env-s10");
const CONV_ID = SilanConversationId.make("conv-s10");

describe("silanThreadReturn", () => {
  it("builds stable conversation scroll keys for draft and persisted conversations", () => {
    expect(silanConversationScrollKey(ENV_ID, null)).toBe("env-s10:__draft__");
    expect(silanConversationScrollKey(ENV_ID, CONV_ID)).toBe("env-s10:conv-s10");
  });
});
