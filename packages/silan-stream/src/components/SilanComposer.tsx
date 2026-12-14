import { useState, type FormEvent, type ReactElement } from "react";

import { DEFAULT_SILAN_MODELS } from "../types.ts";
import { PlusAttachIcon, SendArrowUpIcon } from "./SilanIcons.tsx";

export interface SilanComposerProps {
  readonly value?: string | undefined;
  readonly defaultValue?: string | undefined;
  readonly placeholder?: string | undefined;
  readonly models?: readonly string[] | undefined;
  readonly selectedModel?: string | undefined;
  readonly isStreaming?: boolean | undefined;
  readonly onChange?: ((nextValue: string) => void) | undefined;
  readonly onSubmit?: ((submittedText: string, model: string) => void) | undefined;
  readonly onModelChange?: ((nextModel: string) => void) | undefined;
  readonly onAttachClick?: (() => void) | undefined;
}

export function SilanComposer({
  value,
  defaultValue = "",
  placeholder,
  models = DEFAULT_SILAN_MODELS,
  selectedModel,
  isStreaming = false,
  onChange,
  onSubmit,
  onModelChange,
  onAttachClick,
}: SilanComposerProps): ReactElement {
  const [internalValue, setInternalValue] = useState(defaultValue);
  const [modelIndex, setModelIndex] = useState(0);

  const currentText = value ?? internalValue;
  const modelList = models.length > 0 ? models : DEFAULT_SILAN_MODELS;
  const activeModel = selectedModel ?? modelList[modelIndex % modelList.length] ?? "Opus 5.5";
  const hasContent = currentText.trim().length > 0;

  const resolvedPlaceholder =
    placeholder ??
    (isStreaming ? "她在回复中，现在发出去会顺着听进去…" : "跟她说点什么，或丢份材料进来…");

  const updateText = (next: string) => {
    if (value === undefined) {
      setInternalValue(next);
    }
    onChange?.(next);
  };

  const handleCycleModel = () => {
    const currentIdx = modelList.indexOf(activeModel);
    const nextIdx = ((currentIdx >= 0 ? currentIdx : modelIndex) + 1) % modelList.length;
    const nextModel = modelList[nextIdx] ?? activeModel;
    setModelIndex(nextIdx);
    onModelChange?.(nextModel);
  };

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = currentText.trim();
    if (trimmed.length === 0) return;
    onSubmit?.(trimmed, activeModel);
    updateText("");
  };

  return (
    <div className="dock">
      <form className="composer" onSubmit={handleFormSubmit}>
        <input
          value={currentText}
          onChange={(event) => updateText(event.target.value)}
          placeholder={resolvedPlaceholder}
          aria-label={resolvedPlaceholder}
          autoComplete="off"
        />
        <div className="cbar">
          <button
            type="button"
            className="ibtn"
            style={{ width: 28, height: 28, marginLeft: -5 }}
            aria-label="添加材料或附件"
            onClick={onAttachClick}
          >
            <PlusAttachIcon />
          </button>
          <span className="grow" />
          <button
            type="button"
            className="c-model"
            aria-label={`切换模型，当前 ${activeModel}`}
            onClick={handleCycleModel}
          >
            {activeModel} ▾
          </button>
          <button
            type="submit"
            className="c-send"
            data-on={hasContent ? "true" : "false"}
            aria-label="发送"
          >
            <SendArrowUpIcon />
          </button>
        </div>
      </form>
    </div>
  );
}
