import "../runtime/openuiEnv.ts";

import {
  defineComponent,
  reactive,
  useDataSources,
  useStateField,
  type SourceBinding,
} from "@openuidev/react-lang";
import { useState, type ReactElement } from "react";
import { z } from "zod";

import {
  applyPulseSlipAction,
  createPulseSlipState,
  resolvePulseDraftText,
} from "../state/transitions.ts";
import type { SilanToneMode } from "../types.ts";
import { HighlightedText, useSilanStreamInteraction } from "./context.tsx";

function splitKeyedLines(
  raw: string,
  delimiter: RegExp,
): ReadonlyArray<{ key: string; value: string }> {
  const parts = raw
    .split(delimiter)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  const out: Array<{ key: string; value: string }> = [];
  let offset = 0;
  for (const part of parts) {
    out.push({ key: `${offset}:${part.slice(0, 20)}`, value: part });
    offset += part.length + 1;
  }
  return out;
}

export function SilanBookmarkCard({
  title,
  domain,
  monogram,
  url,
  sourceBinding,
}: {
  readonly title: string;
  readonly domain: string;
  readonly monogram?: string | undefined;
  readonly url?: string | undefined;
  readonly sourceBinding?: SourceBinding | undefined;
}): ReactElement {
  const badgeChar = (
    monogram?.trim()[0] ??
    domain.trim()[0] ??
    title.trim()[0] ??
    "S"
  ).toUpperCase();
  const body = (
    <>
      <span className="u-link-icon serif" aria-hidden="true">
        {badgeChar}
      </span>
      <div>
        <div className="u-link-t">
          <HighlightedText text={title} />
        </div>
        <div className="u-link-d">
          <HighlightedText text={domain} />
        </div>
      </div>
    </>
  );

  if (url && /^https?:\/\//iu.test(url)) {
    return (
      <a
        className="u-link-card"
        href={url}
        target="_blank"
        rel="noreferrer noopener"
        {...sourceBinding}
      >
        {body}
      </a>
    );
  }

  return (
    <div className="u-link-card" {...sourceBinding}>
      {body}
    </div>
  );
}

export const Prose = defineComponent({
  name: "Prose",
  description: "人文无衬线自然正文段落，直接说人话，无机器计时前缀。",
  props: z.object({
    text: z.string(),
  }),
  component: ({ props, bindSource }) => {
    const paragraphs = splitKeyedLines(props.text, /\n{2,}/u);
    if (paragraphs.length === 0) return null;
    return (
      <div className="her-prose" {...bindSource?.()}>
        {paragraphs.map((para) => (
          <p key={para.key}>
            <HighlightedText text={para.value} />
          </p>
        ))}
      </div>
    );
  },
});

export const LinkBookmark = defineComponent({
  name: "LinkBookmark",
  description: "裸链接温润白底书签卡（衬线首字母字标 + 标题 + 域名）。",
  props: z.object({
    title: z.string(),
    domain: z.string(),
    monogram: z.string().optional(),
    url: z.string().optional(),
  }),
  component: ({ props, bindSource }) => (
    <SilanBookmarkCard
      title={props.title}
      domain={props.domain}
      monogram={props.monogram}
      url={props.url}
      sourceBinding={bindSource?.()}
    />
  ),
});

function normalizeMineralSegments(raw: readonly number[]): readonly [number, number, number] {
  const a = Math.max(0, raw[0] ?? 61);
  const b = Math.max(0, raw[1] ?? 30);
  const c = Math.max(0, raw[2] ?? Math.max(0, 100 - a - b));
  const total = a + b + c;
  if (total <= 0) return [61, 30, 9];
  const p1 = Math.round((a / total) * 1000) / 10;
  const p2 = Math.round((b / total) * 1000) / 10;
  const p3 = Math.max(0, Math.round((100 - p1 - p2) * 10) / 10);
  return [p1, p2, p3];
}

const MINERAL_SWATCH_TONES = ["sage", "cobalt", "slate"] as const;

export const EditorialShift = defineComponent({
  name: "EditorialShift",
  description: "杂志级口径反转数据卡（衬线大字新旧对比 + 苔绿徽标 + 三段矿物比例条与图例）。",
  props: z.object({
    currentValue: z.string(),
    previousValue: z.string(),
    badge: z.string(),
    segments: z.array(z.number()),
    legends: z.array(z.string()).optional(),
  }),
  component: ({ props, bindSource }) => {
    const [seg1, seg2] = normalizeMineralSegments(props.segments);
    const legends = props.legends ?? [];
    return (
      <div className="oui-editorial-card" {...bindSource?.()}>
        <div className="ed-metrics">
          <div className="ed-main-num">
            <span className="ed-big serif" {...bindSource?.("currentValue")}>
              <HighlightedText text={props.currentValue} />
            </span>
            <span className="ed-old serif" {...bindSource?.("previousValue")}>
              <HighlightedText text={props.previousValue} />
            </span>
          </div>
          <span className="ed-tag" {...bindSource?.("badge")}>
            <HighlightedText text={props.badge} />
          </span>
        </div>
        <div
          className="ed-bar"
          role="img"
          aria-label={`${props.currentValue} vs ${props.previousValue}`}
        >
          <span className="ed-seg-1" style={{ width: `${seg1}%` }} />
          <span className="ed-seg-2" style={{ width: `${seg2}%` }} />
          <span className="ed-seg-3" />
        </div>
        {legends.length > 0 ? (
          <div className="ed-legend">
            {legends.map((label, idx) => {
              const tone = MINERAL_SWATCH_TONES[idx] ?? "slate";
              return (
                <span key={`${tone}:${label}`} className="ed-leg-i">
                  <span className="ed-swatch" data-tone={tone} />
                  <span>
                    <HighlightedText text={label} />
                  </span>
                </span>
              );
            })}
          </div>
        ) : null}
      </div>
    );
  },
});

export const PulseTile = defineComponent({
  name: "PulseTile",
  description: "脉搏信笺卡上半部的款项或事项态势单元。",
  props: z.object({
    label: z.string(),
    value: z.string(),
    status: z.string(),
    tone: z.enum(["ok", "warn", "neutral"]).optional(),
  }),
  component: ({ props, bindSource }) => {
    const statusClass =
      props.tone === "ok" ? "p-st ok" : props.tone === "warn" ? "p-st warn" : "p-st";
    return (
      <div className="pulse-cell" {...bindSource?.()}>
        <span className="p-lbl">
          <HighlightedText text={props.label} />
        </span>
        <span className="p-val">
          <HighlightedText text={props.value} />
        </span>
        <span className={statusClass}>
          <HighlightedText text={props.status} />
        </span>
      </div>
    );
  },
});

export const ProjectPulseSlip = defineComponent({
  name: "ProjectPulseSlip",
  description:
    "Muse Spaces 式脉搏信笺一体卡（上半三格态势网格 + 下半亚麻拟稿区 + 0ms 语气切换 + 回执丸坍缩）。",
  props: z.object({
    tiles: z.array(PulseTile.ref),
    draftTitle: z.string().optional(),
    calmDraft: z.string().optional(),
    softDraft: z.string().optional(),
    actionLabel: z.string().optional(),
    receiptText: z.string().optional(),
    footnote: z.string().optional(),
    tone: reactive(z.string().optional()),
    slipId: z.string().optional(),
  }),
  component: ({ props, renderNode, statementId, bindSource }) => {
    const ctx = useSilanStreamInteraction();
    const toneField = useStateField("tone", props.tone);
    const dataSources = useDataSources();
    const slipKey = props.slipId ?? statementId ?? "pulse-slip";

    const declaredTone = dataSources?.state["$tone"];
    const initialTone: SilanToneMode =
      toneField.value === "soft" || declaredTone === "soft" ? "soft" : "calm";
    const [localState, setLocalState] = useState(() => createPulseSlipState(initialTone));
    const [hasLocalToneChoice, setHasLocalToneChoice] = useState(false);

    const openuiTone: SilanToneMode | undefined =
      toneField.value === "soft" || toneField.value === "calm"
        ? toneField.value
        : declaredTone === "soft" || declaredTone === "calm"
          ? declaredTone
          : undefined;

    const activeTone: SilanToneMode =
      ctx.toneOverrides[slipKey] ??
      (hasLocalToneChoice ? localState.tone : (openuiTone ?? localState.tone));

    const isSent = ctx.sentSlipIds.has(slipKey) || localState.sent;
    const draftBody = resolvePulseDraftText(props.calmDraft ?? "", props.softDraft, activeTone);

    const handleToneSwitch = (nextTone: SilanToneMode) => {
      setHasLocalToneChoice(true);
      setLocalState((prev) => applyPulseSlipAction(prev, { type: "switchTone", tone: nextTone }));
      toneField.setValue(nextTone);
      ctx.onToneChange?.(slipKey, nextTone);
    };

    const handleSend = () => {
      setLocalState((prev) => applyPulseSlipAction(prev, { type: "send" }));
      ctx.onSendSlip?.(slipKey, draftBody, activeTone);
    };

    const handleUndo = () => {
      setLocalState((prev) => applyPulseSlipAction(prev, { type: "undo" }));
      ctx.onUndoSendSlip?.(slipKey);
    };

    if (isSent) {
      return (
        <div className="receipt-pill" data-slip-id={slipKey} {...bindSource?.()}>
          <span className="receipt-check" aria-hidden="true">
            ✓
          </span>
          <span>{props.receiptText ?? "已复制外发草稿，后续跟进提醒已设好"}</span>
          <button type="button" className="quiet-link" onClick={handleUndo}>
            撤销
          </button>
        </div>
      );
    }

    const showDraftZone = props.calmDraft !== undefined || props.draftTitle !== undefined;

    return (
      <div className="oui-pulse-card" data-slip-id={slipKey} {...bindSource?.()}>
        <div className="pulse-grid">{renderNode(props.tiles)}</div>
        {showDraftZone ? (
          <div className="slip-zone">
            <div className="slip-top">
              <span>{props.draftTitle ?? "拟好要发的话"}</span>
              <span className="tone-switch" role="group" aria-label="语气切换">
                <button
                  type="button"
                  aria-pressed={activeTone === "calm"}
                  onClick={() => handleToneSwitch("calm")}
                >
                  干脆
                </button>
                <button
                  type="button"
                  aria-pressed={activeTone === "soft"}
                  onClick={() => handleToneSwitch("soft")}
                >
                  温和点
                </button>
              </span>
            </div>
            {draftBody.length > 0 ? (
              <div className="slip-text">
                <HighlightedText text={draftBody} />
              </div>
            ) : null}
            {props.actionLabel ? (
              <div className="slip-foot">
                <span className="slip-note">{props.footnote ?? ""}</span>
                <button type="button" className="btn-ink" onClick={handleSend}>
                  {props.actionLabel}
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  },
});

export const ManuscriptFolioCard = defineComponent({
  name: "ManuscriptFolioCard",
  description: "带微倾斜实体叠页缩略图与矿物赭高亮行的作品修订卡，整卡点击推开右侧实体稿纸画布。",
  props: z.object({
    title: z.string(),
    kicker: z.string(),
    excerpt: z.string(),
    folioId: z.string().optional(),
    revertedKicker: z.string().optional(),
    revertedExcerpt: z.string().optional(),
  }),
  component: ({ props, bindSource }) => {
    const ctx = useSilanStreamInteraction();
    const isReverted = props.folioId ? ctx.revertedFolioIds.has(props.folioId) : false;
    const isActive =
      ctx.canvasOpen &&
      (props.folioId === undefined ||
        ctx.activeFolioId === null ||
        ctx.activeFolioId === props.folioId);

    const displayKicker = isReverted ? (props.revertedKicker ?? "已恢复原句") : props.kicker;
    const displayExcerpt = isReverted ? (props.revertedExcerpt ?? props.excerpt) : props.excerpt;

    return (
      <button
        type="button"
        className="oui-folio-card"
        data-active={isActive ? "true" : "false"}
        onClick={() => ctx.onToggleCanvas?.(props.folioId)}
        {...bindSource?.()}
      >
        <div className="folio-info">
          <div className="folio-kicker">
            <HighlightedText text={displayKicker} />
          </div>
          <div className="folio-title serif">
            <HighlightedText text={props.title} />
          </div>
          <div className="folio-excerpt">
            <HighlightedText text={displayExcerpt} />
          </div>
        </div>
        <div className="mini-sheet-wrap" aria-hidden="true">
          <div className="mini-sheet-back" />
          <div className="mini-sheet">
            <span className="ms-h" />
            <span className="ms-l" />
            <span className="ms-l short" />
            <span className="ms-l mark" />
            <span className="ms-l" />
            <span className="ms-l short" />
          </div>
        </div>
      </button>
    );
  },
});

export const SourcePills = defineComponent({
  name: "SourcePills",
  description: "回合底部轻巧出处丸，点按渐进展开或收起原始核查摘录。",
  props: z.object({
    pills: z.array(z.string()),
    excerpts: z.array(z.string()).optional(),
    sourceGroupId: z.string().optional(),
  }),
  component: ({ props, statementId, bindSource }) => {
    const ctx = useSilanStreamInteraction();
    const groupKey = props.sourceGroupId ?? statementId ?? props.pills.join("|");
    const [localOpen, setLocalOpen] = useState(false);

    if (props.pills.length === 0) return null;

    const isControlled = ctx.onToggleAudit !== undefined;
    const isOpen = isControlled ? ctx.openAuditIds.has(groupKey) : localOpen;
    const excerpts = props.excerpts ?? [];

    const handleToggle = () => {
      if (isControlled) {
        ctx.onToggleAudit?.(groupKey);
      } else {
        setLocalOpen((prev) => !prev);
      }
    };

    return (
      <div className="foot-sources-wrap" {...bindSource?.()}>
        <div className="foot-sources">
          {props.pills.map((pill) => (
            <button
              key={pill}
              type="button"
              className="src-pill"
              aria-expanded={excerpts.length > 0 ? isOpen : undefined}
              onClick={handleToggle}
            >
              <span className="src-dot" aria-hidden="true" />
              <span>
                <HighlightedText text={pill} />
              </span>
            </button>
          ))}
        </div>
        {isOpen && excerpts.length > 0 ? (
          <div className="audit-drawer">
            {excerpts.map((line) => (
              <div key={line}>
                · <HighlightedText text={line} />
              </div>
            ))}
          </div>
        ) : null}
      </div>
    );
  },
});
