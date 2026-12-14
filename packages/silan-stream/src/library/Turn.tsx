import "../runtime/openuiEnv.ts";

import { createLibrary, defineComponent } from "@openuidev/react-lang";
import { z } from "zod";

import type { SilanPrimaryCardKind } from "../types.ts";
import {
  EditorialShift,
  LinkBookmark,
  ManuscriptFolioCard,
  ProjectPulseSlip,
  Prose,
  PulseTile,
  SourcePills,
} from "./cards.tsx";
import { HighlightedText } from "./context.tsx";

export const SILAN_PRIMARY_CARD_PRIORITY: Readonly<Record<SilanPrimaryCardKind, number>> = {
  ProjectPulseSlip: 3,
  ManuscriptFolioCard: 2,
  EditorialShift: 1,
};

function getPrimaryCardPriority(typeName: string | undefined): number {
  if (typeName === "ProjectPulseSlip") return SILAN_PRIMARY_CARD_PRIORITY.ProjectPulseSlip;
  if (typeName === "ManuscriptFolioCard") return SILAN_PRIMARY_CARD_PRIORITY.ManuscriptFolioCard;
  if (typeName === "EditorialShift") return SILAN_PRIMARY_CARD_PRIORITY.EditorialShift;
  return 0;
}

const TurnChildSchema = z.union([
  Prose.ref,
  LinkBookmark.ref,
  EditorialShift.ref,
  ProjectPulseSlip.ref,
  ManuscriptFolioCard.ref,
  SourcePills.ref,
]);

export const Turn = defineComponent({
  name: "Turn",
  description: "回合根容器（自然正文起手 + 单轮最多 1 张护栏主实体卡 + 回合底部渐进出处丸）。",
  props: z.object({
    items: z.array(TurnChildSchema),
    timeKicker: z.string().optional(),
  }),
  component: ({ props, renderNode, bindSource }) => {
    let winningIndex = -1;
    let winningPriority = 0;

    props.items.forEach((child, index) => {
      if (!child || typeof child !== "object") return;
      const priority = getPrimaryCardPriority(child.typeName);
      if (priority > winningPriority) {
        winningPriority = priority;
        winningIndex = index;
      }
    });

    const leadItems: unknown[] = [];
    const primaryCardItems: unknown[] = [];
    const footerSourceItems: unknown[] = [];

    props.items.forEach((child, index) => {
      if (!child || typeof child !== "object") return;
      const priority = getPrimaryCardPriority(child.typeName);
      if (priority > 0) {
        if (index === winningIndex) {
          primaryCardItems.push(child);
        }
        return;
      }
      if (child.typeName === "SourcePills") {
        footerSourceItems.push(child);
        return;
      }
      leadItems.push(child);
    });

    return (
      <div className="oui-turn-root" {...bindSource?.()}>
        {props.timeKicker ? (
          <div className="time-kicker">
            <HighlightedText text={props.timeKicker} />
          </div>
        ) : null}
        {renderNode(leadItems)}
        {renderNode(primaryCardItems)}
        {renderNode(footerSourceItems)}
      </div>
    );
  },
});

export const silanOpenUILibrary = createLibrary({
  id: "silan-stream",
  root: "Turn",
  components: [
    Turn,
    Prose,
    LinkBookmark,
    EditorialShift,
    PulseTile,
    ProjectPulseSlip,
    ManuscriptFolioCard,
    SourcePills,
  ],
  componentGroups: [
    {
      name: "TurnStructure",
      components: ["Turn", "Prose", "LinkBookmark", "SourcePills"],
      notes: ["首句直接说自然人话，严禁机器计时头，底部出处渐进披露。"],
    },
    {
      name: "GuardrailedEntityCards",
      components: ["ProjectPulseSlip", "PulseTile", "ManuscriptFolioCard", "EditorialShift"],
      notes: ["单轮最多只允许渲染 1 张主实体卡。"],
    },
  ],
});
