import { useRef, useState, type ReactElement } from "react";

import { compileTurnToOpenUILang } from "../compiler/index.ts";
import { SilanPetalIcon } from "../library/index.ts";
import {
  applyHalfStepMarginAction,
  applyReversibleRevisionAction,
  resolveInStreamControlReply,
} from "../state/transitions.ts";
import {
  DEFAULT_SILAN_CANVAS_DOCUMENT,
  DEFAULT_SILAN_MEMORIES,
  DEFAULT_SILAN_MODELS,
  DEFAULT_SILAN_TOPICS,
  type SilanCanvasDocument,
  type SilanDeskPage,
  type SilanHalfStepMarginNote,
  type SilanMemoryEntry,
  type SilanReversibleRevision,
  type SilanStreamTurnItem,
  type SilanThemePreference,
  type SilanToneMode,
  type SilanTopicItem,
} from "../types.ts";
import { SilanCanvasPane } from "./SilanCanvasPane.tsx";
import { MemoryClockIcon, SettingsGearIcon, SplitCanvasIcon, StreamIcon } from "./SilanIcons.tsx";
import { SilanMemoryView } from "./SilanMemoryView.tsx";
import { SilanStream } from "./SilanStream.tsx";

export const DEFAULT_SILAN_BASELINE_TURNS: readonly SilanStreamTurnItem[] = [
  {
    id: "turn-link-editorial",
    userBookmark: {
      title: "What 500,000 People Want from AI",
      domain: "anthropic.com · Research Report",
      monogram: "A",
    },
    turnInput: {
      prose:
        "主文说编程已占大模型日常用量的近一半，但我顺手核了页面底部的附录底表：原分母剔除了 38% 的短会话与移动端样本。把这块算回去，结论正好反过来：",
      editorialShift: {
        currentValue: "61.0%",
        previousValue: "49.2%",
        badge: "补回 38% 被剔除短会话分母后",
        segments: [61, 30, 9],
        legends: ["日常商量、改话与理乱事 61%", "编程与技术 30%", "其他 9%"],
      },
      sources: {
        sourceGroupId: "a_link",
        pills: ["appendix_weights.csv · 4,210 行"],
        excerpts: [
          "抓取报告正文与附录 appendix_weights.csv 第 14–19 列",
          "发现主文图 2 将 weight=0.382 的未分类短对话设为 excluded，重算全量比例",
        ],
      },
    },
  },
  {
    id: "turn-pulse-slip",
    userText: "王经理昨晚说想加两页成分故事，顺便帮我看下二期款是不是该到了",
    userFiles: ["微信截图.png", "年度合同.pdf"],
    turnInput: {
      prose:
        "二期款已经晚了五天；昨晚新提的两页不在原合同范围内，按你定过的规矩先报价再动笔。我把账和要发的话拢在一块了：",
      pulseSlip: {
        slipId: "slip-wang",
        tiles: [
          { label: "首款", value: "¥18,000", status: "11 月 12 日已到", tone: "ok" },
          { label: "二期款", value: "¥18,000", status: "晚了 5 天", tone: "warn" },
          { label: "成分故事 2 页", value: "+ ¥3,200", status: "合同第 4 条增项", tone: "warn" },
        ],
        draftTitle: "拟好发给王经理的话",
        calmDraft:
          "王经理好，第二笔款 ¥18,000 按合同是 12 月 5 日到，麻烦帮忙看下流程走到哪了。另外成分故事那两页属于合同外新增，按第 4 条报价 ¥3,200，您确认后我这边就开始写。",
        softDraft:
          "王经理早，咱们二期款按合同是 5 号走完，您空了帮我瞄一眼财务进度。另外昨晚提的两页成分故事不在原合同里，按第 4 条算增项是 ¥3,200，您点头我今天就开写。",
        actionLabel: "复制发给王经理",
        receiptText: "已复制催款与增项报价，周五未回音再提醒你",
        footnote: "FAQ 第 5 版已按上次温和口径改妥",
        defaultTone: "calm",
      },
      sources: {
        sourceGroupId: "a_follow",
        pills: ["年度合同.pdf §4", "收款台账"],
        excerpts: [
          "核对合同第 4 条：范围外增项按 ¥1,600/页计",
          "命中 10 月 19 日规矩：客户临时加活先报增项价再动笔",
        ],
      },
    },
  },
  {
    id: "turn-folio-canvas",
    turnInput: {
      timeKicker: "昨晚 23:15",
      prose:
        "目录新进的《财政年鉴表 4》把第三段“转移支付兜底”那句推翻了，我先替你在原稿里改实了，和前天写 AI 那篇一样，都是把“没出事”当成了“能撑住”。",
      manuscriptFolio: {
        folioId: "folio-fiscal-3",
        title: "三、偿债现金流的口径错觉",
        kicker: "已替你核改第 3 段 · 写下去即保留",
        excerpt:
          "表 4 分省决算里 83.6% 的转移支付已锁死专项用途，19 个样本省的县级可统筹净余额实为 -4.2%…",
        revertedKicker: "已恢复原句",
        revertedExcerpt: "账面上似乎可由上级转移支付兜底覆盖。只要年内未出现公开城投技术性违约…",
      },
    },
  },
];

export interface SilanDeskShellProps {
  readonly defaultPage?: SilanDeskPage | undefined;
  readonly defaultCanvasOpen?: boolean | undefined;
  readonly defaultDrawerOpen?: boolean | undefined;
  readonly narrow?: boolean | undefined;
  readonly theme?: SilanThemePreference | undefined;
  readonly showOpenUILang?: boolean | undefined;
  readonly userBadgeLabel?: string | undefined;
  readonly topicTitle?: string | undefined;
  readonly topics?: readonly SilanTopicItem[] | undefined;
  readonly turns?: readonly SilanStreamTurnItem[] | undefined;
  readonly canvasDocument?: SilanCanvasDocument | undefined;
  readonly memories?: readonly SilanMemoryEntry[] | undefined;
  readonly models?: readonly string[] | undefined;
  readonly defaultFindOpen?: boolean | undefined;
  readonly defaultSearchQuery?: string | undefined;
  readonly onSubmitStreamMessage?: ((text: string, model: string) => void) | undefined;
  readonly onRevisionChange?: ((revision: SilanReversibleRevision) => void) | undefined;
  readonly onHalfStepChange?: ((note: SilanHalfStepMarginNote) => void) | undefined;
  readonly onDeleteMemory?: ((memoryId: string) => void) | undefined;
  readonly onSubmitMemorySentence?: ((sentence: string) => void) | undefined;
  readonly onSelectTopic?: ((topic: SilanTopicItem) => void) | undefined;
  readonly onOpenSettings?: (() => void) | undefined;
  readonly onSlipAction?:
    | ((
        slipId: string,
        action: "send" | "undo" | "tone",
        tone?: SilanToneMode,
      ) => void | boolean | Promise<void | boolean>)
    | undefined;
}

export function SilanDeskShell({
  defaultPage = "stream",
  defaultCanvasOpen = false,
  defaultDrawerOpen = false,
  narrow = false,
  theme = "auto",
  showOpenUILang = false,
  userBadgeLabel = "林",
  topicTitle,
  topics = DEFAULT_SILAN_TOPICS,
  turns: controlledTurns,
  canvasDocument: controlledCanvasDoc,
  memories: controlledMemories,
  models = DEFAULT_SILAN_MODELS,
  defaultFindOpen = false,
  defaultSearchQuery = "",
  onSubmitStreamMessage,
  onRevisionChange,
  onHalfStepChange,
  onDeleteMemory,
  onSubmitMemorySentence,
  onSelectTopic,
  onOpenSettings,
  onSlipAction,
}: SilanDeskShellProps): ReactElement {
  const [page, setPage] = useState<SilanDeskPage>(defaultPage);
  const [canvasOpen, setCanvasOpen] = useState(defaultCanvasOpen);
  const [drawerOpen, setDrawerOpen] = useState(defaultDrawerOpen);
  const [activeTopicTitle, setActiveTopicTitle] = useState(
    topicTitle ?? topics[0]?.title ?? "A 品牌与随手精读",
  );
  const [activeFolioId, setActiveFolioId] = useState<string | null>("folio-fiscal-3");
  const [selectedModel, setSelectedModel] = useState(models[0] ?? "Opus 5.5");

  const [internalTurns, setInternalTurns] = useState<readonly SilanStreamTurnItem[]>(
    DEFAULT_SILAN_BASELINE_TURNS,
  );
  const [internalDoc, setInternalDoc] = useState<SilanCanvasDocument>(
    controlledCanvasDoc ?? DEFAULT_SILAN_CANVAS_DOCUMENT,
  );
  const [internalMemories, setInternalMemories] =
    useState<readonly SilanMemoryEntry[]>(DEFAULT_SILAN_MEMORIES);

  const [sentSlipIds, setSentSlipIds] = useState<ReadonlySet<string>>(() => new Set());
  const [toneOverrides, setToneOverrides] = useState<Readonly<Record<string, SilanToneMode>>>({});
  const [openAuditIds, setOpenAuditIds] = useState<ReadonlySet<string>>(() => new Set());
  const nextTurnSeqRef = useRef(1);
  const nextMemSeqRef = useRef(1);

  const turns = controlledTurns ?? internalTurns;
  const doc = controlledCanvasDoc ?? internalDoc;
  const memories = controlledMemories ?? internalMemories;

  const revertedFolioIds: ReadonlySet<string> =
    doc.revision.status === "reverted" && doc.revision.folioId
      ? new Set([doc.revision.folioId])
      : new Set();

  const hasPendingPulseSlip = sentSlipIds.size === 0;
  const isSplit = canvasOpen && page === "stream";
  const rootClassName =
    theme === "dark" ? "silan-desk dark" : theme === "light" ? "silan-desk light" : "silan-desk";

  const handleToggleCanvas = (folioId?: string) => {
    setPage("stream");
    if (folioId) {
      setActiveFolioId(folioId);
      setCanvasOpen((prev) => (activeFolioId === folioId ? !prev : true));
    } else {
      setCanvasOpen((prev) => !prev);
    }
  };

  const handleStreamSubmit = (text: string, model: string) => {
    if (controlledTurns === undefined) {
      const reply = resolveInStreamControlReply(text);
      const turnId = `turn-extra-${nextTurnSeqRef.current}`;
      nextTurnSeqRef.current += 1;
      setInternalTurns((prev) => [
        ...prev,
        {
          id: turnId,
          userText: text,
          openuiLang: compileTurnToOpenUILang({ prose: reply }),
        },
      ]);
    }
    onSubmitStreamMessage?.(text, model);
  };

  return (
    <div
      className={rootClassName}
      data-narrow={narrow ? "true" : "false"}
      data-split={isSplit ? "true" : "false"}
      data-theme={theme === "auto" ? undefined : theme}
    >
      <nav className="rail" aria-label="案头侧轨导航">
        <button
          type="button"
          className="ric logo"
          aria-label="切换手头话题抽屉"
          aria-expanded={drawerOpen}
          onClick={() => setDrawerOpen((prev) => !prev)}
        >
          <SilanPetalIcon size={19} />
        </button>
        <button
          type="button"
          className="ric"
          aria-label="对话流"
          aria-current={page === "stream" ? "true" : "false"}
          onClick={() => {
            setPage("stream");
            setDrawerOpen(false);
          }}
        >
          <StreamIcon />
          {hasPendingPulseSlip ? <span className="dot-b" aria-hidden="true" /> : null}
        </button>
        <button
          type="button"
          className="ric"
          aria-label="并排实体稿纸"
          aria-current={canvasOpen ? "true" : "false"}
          onClick={() => {
            setPage("stream");
            setCanvasOpen((prev) => !prev);
            setDrawerOpen(false);
          }}
        >
          <SplitCanvasIcon />
        </button>
        <button
          type="button"
          className="ric"
          aria-label="记忆"
          aria-current={page === "memory" ? "true" : "false"}
          onClick={() => {
            setPage("memory");
            setCanvasOpen(false);
            setDrawerOpen(false);
          }}
        >
          <MemoryClockIcon />
        </button>
        <span className="rail-gap" />
        {onOpenSettings ? (
          <button
            type="button"
            className="ric"
            aria-label="设置"
            onClick={() => {
              setDrawerOpen(false);
              onOpenSettings();
            }}
          >
            <SettingsGearIcon />
          </button>
        ) : null}
        <span className="me-badge" aria-label={`本机主理人 ${userBadgeLabel}`}>
          {userBadgeLabel}
        </span>
      </nav>

      {drawerOpen ? (
        <>
          <button
            type="button"
            className="drawer-mask"
            aria-label="收起话题抽屉"
            onClick={() => setDrawerOpen(false)}
          />
          <aside className="drawer" aria-label="话题折叠抽屉">
            <div className="d-sec">手头在忙</div>
            {topics.map((topic) => {
              const isCurrent =
                page === "stream" &&
                (topic.opensCanvas ? canvasOpen : !canvasOpen && activeTopicTitle === topic.title);
              return (
                <button
                  key={topic.id}
                  type="button"
                  className="d-it"
                  aria-current={isCurrent ? "true" : "false"}
                  onClick={() => {
                    setPage("stream");
                    setActiveTopicTitle(topic.title);
                    setCanvasOpen(Boolean(topic.opensCanvas));
                    setDrawerOpen(false);
                    onSelectTopic?.(topic);
                  }}
                >
                  <span className="t">{topic.title}</span>
                </button>
              );
            })}
            <div className="d-sec">长期留存</div>
            <button
              type="button"
              className="d-it"
              aria-current={page === "memory" ? "true" : "false"}
              onClick={() => {
                setPage("memory");
                setCanvasOpen(false);
                setDrawerOpen(false);
              }}
            >
              <span className="t">记忆</span>
            </button>
          </aside>
        </>
      ) : null}

      <main className="stream-pane">
        {page === "memory" ? (
          <SilanMemoryView
            memories={memories}
            models={models}
            selectedModel={selectedModel}
            onModelChange={setSelectedModel}
            onTopicClick={() => setDrawerOpen((prev) => !prev)}
            onDeleteMemory={(memoryId) => {
              if (controlledMemories === undefined) {
                setInternalMemories((prev) => prev.filter((item) => item.id !== memoryId));
              }
              onDeleteMemory?.(memoryId);
            }}
            onSubmitMemorySentence={(sentence) => {
              if (controlledMemories === undefined) {
                const id = `mem-shell-${nextMemSeqRef.current}`;
                nextMemSeqRef.current += 1;
                setInternalMemories((prev) => [{ id, text: sentence, from: "刚刚" }, ...prev]);
              }
              onSubmitMemorySentence?.(sentence);
            }}
          />
        ) : (
          <SilanStream
            topicTitle={topicTitle ?? activeTopicTitle}
            turns={turns}
            canvasOpen={canvasOpen}
            activeFolioId={activeFolioId}
            revertedFolioIds={revertedFolioIds}
            sentSlipIds={sentSlipIds}
            toneOverrides={toneOverrides}
            openAuditIds={openAuditIds}
            showOpenUILang={showOpenUILang}
            defaultFindOpen={defaultFindOpen}
            defaultSearchQuery={defaultSearchQuery}
            models={models}
            selectedModel={selectedModel}
            onModelChange={setSelectedModel}
            onTopicClick={() => setDrawerOpen((prev) => !prev)}
            onToggleCanvas={handleToggleCanvas}
            onToneChange={(slipId, nextTone) => {
              setToneOverrides((prev) => ({ ...prev, [slipId]: nextTone }));
              void onSlipAction?.(slipId, "tone", nextTone);
            }}
            onSendSlip={(slipId, _draftText, tone) => {
              setSentSlipIds((prev) => new Set([...prev, slipId]));
              const outcome = onSlipAction?.(slipId, "send", tone);
              if (outcome === false) {
                setSentSlipIds((prev) => {
                  const copy = new Set(prev);
                  copy.delete(slipId);
                  return copy;
                });
              } else if (outcome && typeof outcome === "object" && "then" in outcome) {
                void outcome.then((accepted) => {
                  if (accepted === false) {
                    setSentSlipIds((prev) => {
                      const copy = new Set(prev);
                      copy.delete(slipId);
                      return copy;
                    });
                  }
                });
              }
            }}
            onUndoSendSlip={(slipId) => {
              setSentSlipIds((prev) => {
                const copy = new Set(prev);
                copy.delete(slipId);
                return copy;
              });
              void onSlipAction?.(slipId, "undo", toneOverrides[slipId]);
            }}
            onToggleAudit={(groupId) => {
              setOpenAuditIds((prev) => {
                const copy = new Set(prev);
                if (copy.has(groupId)) copy.delete(groupId);
                else copy.add(groupId);
                return copy;
              });
            }}
            onSubmitMessage={handleStreamSubmit}
          />
        )}
      </main>

      {isSplit ? (
        <SilanCanvasPane
          document={doc}
          onClose={() => setCanvasOpen(false)}
          onRevisionChange={(nextRevision) => {
            if (controlledCanvasDoc === undefined) {
              setInternalDoc((prev) => ({
                ...prev,
                revision: applyReversibleRevisionAction(prev.revision, {
                  type:
                    nextRevision.status === "reverted"
                      ? "revert"
                      : nextRevision.status === "retained"
                        ? "continueEditing"
                        : nextRevision.showSource !== prev.revision.showSource
                          ? "toggleSource"
                          : "restore",
                }),
              }));
            }
            onRevisionChange?.(nextRevision);
          }}
          onHalfStepChange={(nextNote) => {
            if (controlledCanvasDoc === undefined) {
              setInternalDoc((prev) => ({
                ...prev,
                halfStepNote: prev.halfStepNote
                  ? applyHalfStepMarginAction(prev.halfStepNote, {
                      type:
                        nextNote.status === "kept"
                          ? "keep"
                          : nextNote.status === "reverted"
                            ? "revert"
                            : nextNote.status === "pending" &&
                                prev.halfStepNote.status !== "pending"
                              ? "reopen"
                              : "passWithoutClick",
                    })
                  : nextNote,
              }));
            }
            onHalfStepChange?.(nextNote);
          }}
        />
      ) : null}
    </div>
  );
}
