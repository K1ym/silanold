import { useRef, useState, type ReactElement } from "react";

import { DEFAULT_SILAN_MEMORIES, type SilanMemoryEntry } from "../types.ts";
import { SilanComposer } from "./SilanComposer.tsx";
import { ChevronDownIcon } from "./SilanIcons.tsx";

export interface SilanMemoryViewProps {
  readonly memories?: readonly SilanMemoryEntry[] | undefined;
  readonly models?: readonly string[] | undefined;
  readonly selectedModel?: string | undefined;
  readonly onTopicClick?: (() => void) | undefined;
  readonly onDeleteMemory?: ((memoryId: string) => void) | undefined;
  readonly onSubmitMemorySentence?: ((sentence: string) => void) | undefined;
  readonly onModelChange?: ((model: string) => void) | undefined;
}

export function SilanMemoryView({
  memories: controlledMemories,
  models,
  selectedModel,
  onTopicClick,
  onDeleteMemory,
  onSubmitMemorySentence,
  onModelChange,
}: SilanMemoryViewProps): ReactElement {
  const [internalMemories, setInternalMemories] =
    useState<readonly SilanMemoryEntry[]>(DEFAULT_SILAN_MEMORIES);
  const nextMemorySeqRef = useRef(1);

  const list = controlledMemories ?? internalMemories;

  const handleDelete = (memoryId: string) => {
    if (controlledMemories === undefined) {
      setInternalMemories((prev) => prev.filter((item) => item.id !== memoryId));
    }
    onDeleteMemory?.(memoryId);
  };

  const handleAddOrUpdate = (sentence: string) => {
    const trimmed = sentence.trim();
    if (trimmed.length === 0) return;
    if (controlledMemories === undefined) {
      const id = `mem-added-${nextMemorySeqRef.current}`;
      nextMemorySeqRef.current += 1;
      setInternalMemories((prev) => [{ id, text: trimmed, from: "刚刚" }, ...prev]);
    }
    onSubmitMemorySentence?.(trimmed);
  };

  return (
    <>
      <header className="topbar">
        <button type="button" className="topic-btn" onClick={onTopicClick}>
          <span>记忆</span>
          <ChevronDownIcon />
        </button>
        <span className="grow" />
      </header>

      <div className="stream-body">
        <div className="stream-col">
          <div className="mem-card" aria-label="平常话记忆清单">
            {list.map((entry) => (
              <div key={entry.id} className="mem-row" data-memory-id={entry.id}>
                <div>
                  <span>{entry.text}</span>
                  <span className="mem-from">{entry.from}</span>
                </div>
                <button
                  type="button"
                  className="quiet-link mem-del"
                  onClick={() => handleDelete(entry.id)}
                >
                  删掉
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>

      <SilanComposer
        placeholder="直接跟她说一句就能改记忆…"
        models={models}
        selectedModel={selectedModel}
        onModelChange={onModelChange}
        onSubmit={(sentence) => handleAddOrUpdate(sentence)}
      />
    </>
  );
}
