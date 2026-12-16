import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import type {
  SilanBotGroup,
  SilanBotId,
  SilanBotRosterEntry,
  SilanBotRunnerOverride,
} from "@t3tools/contracts/silan/bots";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import type { RefObject } from "react";

import type { ProviderInstanceEntry } from "../../../providerInstances";
import type { GroupSpaceSwitchPlan } from "../../../silan/bots/botState.logic";
import type { PopoverCreateHandle } from "../../ui/popover";

export type GroupSpaceTileState = "idle" | "working" | "needsYou";

export interface GroupBoundSpaceSummary {
  readonly id: SilanSpaceId;
  readonly title: string;
  readonly isPureResearch: boolean;
}

export type GroupSpaceConflictPlan = Extract<GroupSpaceSwitchPlan, { readonly kind: "conflict" }>;

export interface SilanGroupDetailsCardProps {
  readonly hostRef: ScopedThreadRef;
  readonly anchor: RefObject<Element | null>;
  readonly handle: ReturnType<typeof PopoverCreateHandle>;
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly group: SilanBotGroup;
  readonly bots: ReadonlyArray<SilanBotRosterEntry>;
  readonly spaces?: ReadonlyArray<GroupBoundSpaceSummary>;
  readonly boundSpace?: GroupBoundSpaceSummary | null;
  readonly spaceTileState?: GroupSpaceTileState;
  readonly providerEntries?: ReadonlyArray<ProviderInstanceEntry>;
  readonly runnerOverrides?: ReadonlyArray<SilanBotRunnerOverride> | undefined;
  readonly providerLabelsByInstanceId?: ReadonlyMap<string, string>;
  readonly runningBotIds?: ReadonlySet<SilanBotId>;
  readonly waitingBotIds?: ReadonlySet<SilanBotId>;
  readonly onRequestDissolve: () => void;
  readonly onRequestCreateBot?: (tab: "template" | "silan") => void;
}
