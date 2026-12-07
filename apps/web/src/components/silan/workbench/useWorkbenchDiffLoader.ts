import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  SILAN_WORK_DIFF_DEFAULT_MAX_BYTES,
  type SilanWork,
  type SilanWorkGitHandoff,
} from "@t3tools/contracts/silan/work";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { useStableCallback } from "../../../hooks/useStableCallback";
import { silan } from "../../../state/silan";
import { useAtomCommand } from "../../../state/use-atom-command";
import type { DiffPreviewState } from "../SilanWorkGitHandoffDiffAndGate";
import { formatWorkGitFailure } from "../SilanWorkGitHandoffPanel";

interface RangeScopedDiffState {
  readonly rangeKey: string;
  readonly state: DiffPreviewState;
}

export function useWorkbenchDiffLoader({
  environmentId,
  effectiveWork,
  gitHandoff,
  canReadDiff,
}: {
  readonly environmentId: EnvironmentId;
  readonly effectiveWork: SilanWork | null;
  readonly gitHandoff: SilanWorkGitHandoff | undefined;
  readonly canReadDiff: boolean;
}) {
  const gt = useGT();
  const readWorkDiff = useStableCallback(
    useAtomCommand(silan.readWorkDiff, {
      label: "readWorkDiff",
      reportFailure: false,
    }),
  );
  const formatFailure = useStableCallback((failure: unknown) => formatWorkGitFailure(failure, gt));

  const workId = effectiveWork?.id ?? null;
  const baseCommit = gitHandoff?.baseCommit ?? null;
  const headCommit = gitHandoff?.headCommit ?? null;
  const rangeKey =
    workId && baseCommit && headCommit
      ? `${environmentId}:${workId}:${baseCommit}:${headCommit}`
      : null;

  const [scopedDiff, setScopedDiff] = useState<RangeScopedDiffState | null>(null);
  const [fileDiffState, setFileDiffState] = useState<DiffPreviewState | null>(null);
  const [activeFilePath, setActiveFilePath] = useState<string | null>(null);
  const [focusLine, setFocusLine] = useState<number | null>(null);

  const canFetch =
    Boolean(rangeKey) && canReadDiff && typeof silan.readWorkDiff?.permissionAtom === "function";

  const diffState: DiffPreviewState | null =
    scopedDiff && scopedDiff.rangeKey === rangeKey
      ? scopedDiff.state
      : canFetch
        ? {
            pathPrefix: null,
            diffText: "",
            loadedBytes: 0,
            totalBytes: 0,
            nextCursor: null,
            truncated: false,
            loading: true,
            error: null,
          }
        : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads initial diff patch and target-branch ahead/behind status whenever the inspected commit range changes
  useEffect(() => {
    if (
      !rangeKey ||
      !workId ||
      !baseCommit ||
      !headCommit ||
      !canReadDiff ||
      typeof silan.readWorkDiff?.permissionAtom !== "function"
    ) {
      return;
    }
    let cancelled = false;
    void readWorkDiff({
      environmentId,
      input: {
        workId,
        baseCommit,
        headCommit,
        maxBytes: SILAN_WORK_DIFF_DEFAULT_MAX_BYTES,
      },
    }).then((outcome) => {
      if (cancelled) return;
      if (AsyncResult.isFailure(outcome)) {
        setScopedDiff({
          rangeKey,
          state: {
            pathPrefix: null,
            diffText: "",
            loadedBytes: 0,
            totalBytes: 0,
            nextCursor: null,
            truncated: false,
            loading: false,
            error: formatFailure(squashAtomCommandFailure(outcome)),
          },
        });
        return;
      }
      const page = outcome.value;
      setScopedDiff({
        rangeKey,
        state: {
          pathPrefix: null,
          diffText: page.diff,
          loadedBytes: page.byteOffset + page.byteLength,
          totalBytes: page.totalBytes,
          nextCursor: page.nextCursor,
          truncated: page.truncated,
          loading: false,
          error: null,
          behindTarget: page.behindTarget,
          targetHeadCommit: page.targetHeadCommit,
        },
      });
    });
    return () => {
      cancelled = true;
    };
  }, [
    rangeKey,
    environmentId,
    workId,
    baseCommit,
    headCommit,
    canReadDiff,
    readWorkDiff,
    formatFailure,
  ]);

  const loadFullDiff = async (cursor?: string | null) => {
    if (!rangeKey || !workId || !baseCommit || !headCommit || !canFetch) return;
    const append = Boolean(cursor);
    setScopedDiff((prev) => {
      const cur = prev?.rangeKey === rangeKey ? prev.state : null;
      return {
        rangeKey,
        state: {
          pathPrefix: null,
          diffText: append && cur ? cur.diffText : "",
          loadedBytes: append && cur ? cur.loadedBytes : 0,
          totalBytes: append && cur ? cur.totalBytes : 0,
          nextCursor: append && cur ? cur.nextCursor : null,
          truncated: append && cur ? cur.truncated : false,
          loading: true,
          error: null,
          behindTarget: cur?.behindTarget,
          targetHeadCommit: cur?.targetHeadCommit,
        },
      };
    });

    const outcome = await readWorkDiff({
      environmentId,
      input: {
        workId,
        baseCommit,
        headCommit,
        ...(cursor ? { cursor } : {}),
        maxBytes: SILAN_WORK_DIFF_DEFAULT_MAX_BYTES,
      },
    });
    if (AsyncResult.isFailure(outcome)) {
      setScopedDiff((prev) => {
        const cur = prev?.rangeKey === rangeKey ? prev.state : null;
        return {
          rangeKey,
          state: {
            pathPrefix: null,
            diffText: cur?.diffText ?? "",
            loadedBytes: cur?.loadedBytes ?? 0,
            totalBytes: cur?.totalBytes ?? 0,
            nextCursor: cur?.nextCursor ?? null,
            truncated: cur?.truncated ?? false,
            loading: false,
            error: formatFailure(squashAtomCommandFailure(outcome)),
            behindTarget: cur?.behindTarget,
            targetHeadCommit: cur?.targetHeadCommit,
          },
        };
      });
      return;
    }
    const page = outcome.value;
    setScopedDiff((prev) => {
      const cur = prev?.rangeKey === rangeKey ? prev.state : null;
      return {
        rangeKey,
        state: {
          pathPrefix: null,
          diffText: append && cur ? `${cur.diffText}${page.diff}` : page.diff,
          loadedBytes: page.byteOffset + page.byteLength,
          totalBytes: page.totalBytes,
          nextCursor: page.nextCursor,
          truncated: page.truncated,
          loading: false,
          error: null,
          behindTarget: page.behindTarget,
          targetHeadCommit: page.targetHeadCommit,
        },
      };
    });
  };

  const handleSelectDiffFile = async (filePath: string, line?: number) => {
    setActiveFilePath(filePath);
    setFocusLine(line ?? null);
    if (
      workId &&
      baseCommit &&
      headCommit &&
      canFetch &&
      diffState?.truncated &&
      !diffState.diffText.includes(`b/${filePath}`)
    ) {
      setFileDiffState({
        pathPrefix: filePath,
        diffText: "",
        loadedBytes: 0,
        totalBytes: 0,
        nextCursor: null,
        truncated: false,
        loading: true,
        error: null,
      });
      const outcome = await readWorkDiff({
        environmentId,
        input: {
          workId,
          baseCommit,
          headCommit,
          pathPrefix: filePath,
          maxBytes: SILAN_WORK_DIFF_DEFAULT_MAX_BYTES,
        },
      });
      if (AsyncResult.isSuccess(outcome)) {
        setFileDiffState({
          pathPrefix: filePath,
          diffText: outcome.value.diff,
          loadedBytes: outcome.value.byteOffset + outcome.value.byteLength,
          totalBytes: outcome.value.totalBytes,
          nextCursor: outcome.value.nextCursor,
          truncated: outcome.value.truncated,
          loading: false,
          error: null,
        });
      }
    }
  };

  const resetLoadedDiff = () => {
    setScopedDiff(null);
    setFileDiffState(null);
  };

  return {
    diffState,
    fileDiffState,
    activeFilePath,
    focusLine,
    loadFullDiff,
    handleSelectDiffFile,
    resetLoadedDiff,
  };
}
