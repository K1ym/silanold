import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS, type EnvironmentId } from "@t3tools/contracts";
import type { SilanDataPackagePayload } from "@t3tools/contracts/silan/dataPackage";
import { AsyncResult } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { useRef, useState } from "react";

import { SettingsRow, SettingsSection } from "../../../components/settings/settingsLayout";
import { useSearchableSetting } from "../../../components/settings/settingsSearch";
import { Button } from "../../../components/ui/button";
import { connectionAtomRuntime } from "../../../connection/runtime";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import {
  parseSilanDataPackageFile,
  serializeSilanDataPackage,
  silanDataPackageFilename,
  summarizeSilanDataPackageCounts,
  summarizeSilanDataPackageImport,
  type SilanDataPackageHeadline,
  type SilanDataPackageImportEntity,
  type SilanDataPackageImportPreview,
} from "./silanDataPackage.logic";

const exportDataPackageCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-export-data-package",
  tag: WS_METHODS.silanExportDataPackage,
});

const importDataPackageCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-import-data-package",
  tag: WS_METHODS.silanImportDataPackage,
});

function downloadJson(contents: string, filename: string): void {
  const blob = new Blob([contents], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

type ExportState =
  | { readonly kind: "idle" }
  | { readonly kind: "busy" }
  | { readonly kind: "done"; readonly filename: string; readonly counts: SilanDataPackageHeadline }
  | { readonly kind: "failed" };

type RestoreState =
  | { readonly kind: "idle" }
  | { readonly kind: "checking" }
  | {
      readonly kind: "preview";
      readonly fileName: string;
      readonly payload: SilanDataPackagePayload;
      readonly preview: SilanDataPackageImportPreview;
    }
  | {
      readonly kind: "applying";
      readonly fileName: string;
      readonly preview: SilanDataPackageImportPreview;
    }
  | { readonly kind: "applied"; readonly preview: SilanDataPackageImportPreview }
  | { readonly kind: "failed"; readonly reason: "notBackup" | "newerVersion" | "failed" };

/** Backup & restore of the workspace on one connected device, plus an honest storage note. */
export function SilanDataPackageSettings({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const supported = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.silanConversations === true,
  );
  const canExport = useAtomValue(exportDataPackageCommand.permissionAtom(environmentId));
  const canImport = useAtomValue(importDataPackageCommand.permissionAtom(environmentId));
  const exportPackage = useAtomCommand(exportDataPackageCommand, { reportFailure: false });
  const importPackage = useAtomCommand(importDataPackageCommand, { reportFailure: false });
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [exportState, setExportState] = useState<ExportState>({ kind: "idle" });
  const [restoreState, setRestoreState] = useState<RestoreState>({ kind: "idle" });

  if (!supported) return null;

  const backupMeta = setting("silan-data-backup");
  const restoreMeta = setting("silan-data-restore");
  const storageMeta = setting("silan-storage-security");

  const handleExport = async () => {
    if (!canExport || exportState.kind === "busy") return;
    setExportState({ kind: "busy" });
    const result = await exportPackage({ environmentId, input: {} });
    if (!AsyncResult.isSuccess(result)) {
      setExportState({ kind: "failed" });
      return;
    }
    const filename = silanDataPackageFilename(new Date());
    downloadJson(serializeSilanDataPackage(result.value.package), filename);
    setExportState({
      kind: "done",
      filename,
      counts: summarizeSilanDataPackageCounts(result.value.counts),
    });
  };

  const handleFileChosen = async (file: File) => {
    setRestoreState({ kind: "checking" });
    const parsed = parseSilanDataPackageFile(await file.text());
    if (!parsed.ok) {
      setRestoreState({ kind: "failed", reason: parsed.reason });
      return;
    }
    const result = await importPackage({
      environmentId,
      input: { package: parsed.payload, dryRun: true },
    });
    if (!AsyncResult.isSuccess(result)) {
      setRestoreState({ kind: "failed", reason: "failed" });
      return;
    }
    setRestoreState({
      kind: "preview",
      fileName: file.name,
      payload: parsed.payload,
      preview: summarizeSilanDataPackageImport(result.value.summary),
    });
  };

  const handleApply = async () => {
    if (restoreState.kind !== "preview") return;
    const { payload, fileName, preview } = restoreState;
    setRestoreState({ kind: "applying", fileName, preview });
    const result = await importPackage({
      environmentId,
      input: { package: payload, dryRun: false },
    });
    if (!AsyncResult.isSuccess(result)) {
      setRestoreState({ kind: "failed", reason: "failed" });
      return;
    }
    setRestoreState({
      kind: "applied",
      preview: summarizeSilanDataPackageImport(result.value.summary),
    });
  };

  const entityLabel = (entity: SilanDataPackageImportEntity, count: number): string => {
    switch (entity) {
      case "spaces":
        return gt("{count, plural, one {{count} space} other {{count} spaces}}", {
          count,
          $context: "silan data package count",
        });
      case "notePages":
        return gt("{count, plural, one {{count} note} other {{count} notes}}", {
          count,
          $context: "silan data package count",
        });
      case "conversations":
        return gt("{count, plural, one {{count} conversation} other {{count} conversations}}", {
          count,
          $context: "silan data package count",
        });
      case "messages":
        return gt("{count, plural, one {{count} message} other {{count} messages}}", {
          count,
          $context: "silan data package count",
        });
      case "memories":
        return gt("{count, plural, one {{count} memory} other {{count} memories}}", {
          count,
          $context: "silan data package count",
        });
      case "bots":
        return gt("{count, plural, one {{count} Bot} other {{count} Bots}}", {
          count,
          $context: "silan data package count",
        });
    }
  };

  const listEntities = (
    preview: SilanDataPackageImportPreview,
    pick: "imported" | "skipped",
  ): string =>
    preview.rows
      .filter((row) => row[pick] > 0)
      .map((row) => entityLabel(row.entity, row[pick]))
      .join(" · ");

  const restoreError = (() => {
    if (restoreState.kind !== "failed") return null;
    switch (restoreState.reason) {
      case "notBackup":
        return gt("This file is not a Silan backup. Choose a file exported from this page.");
      case "newerVersion":
        return gt("This backup comes from a newer version of Silan. Update Silan, then try again.");
      case "failed":
        return gt("Could not restore this backup. Check the connection, then try again.");
    }
  })();

  const restoreBusy = restoreState.kind === "checking" || restoreState.kind === "applying";

  return (
    <SettingsSection id="silan-data-package" title={gt("Backup & restore")}>
      <SettingsRow
        id={backupMeta.id}
        title={backupMeta.title}
        description={gt(
          "Download your spaces, notes, conversations, and memories as one file. Saved API keys and credentials are never included.",
        )}
        control={
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={!canExport || exportState.kind === "busy"}
            onClick={() => void handleExport()}
          >
            {exportState.kind === "busy" ? <T>Exporting…</T> : <T>Export backup</T>}
          </Button>
        }
      >
        {exportState.kind === "done" ? (
          <p role="status" className="mt-1 text-xs text-muted-foreground tabular-nums">
            {gt("Saved {file}", { file: exportState.filename })}
            {" · "}
            {[
              entityLabel("spaces", exportState.counts.spaces),
              entityLabel("notePages", exportState.counts.notes),
              entityLabel("conversations", exportState.counts.conversations),
              entityLabel("memories", exportState.counts.memories),
            ].join(" · ")}
          </p>
        ) : exportState.kind === "failed" ? (
          <p role="alert" className="mt-1 text-xs text-destructive-foreground">
            <T>Could not create the backup. Check the connection, then try again.</T>
          </p>
        ) : null}
      </SettingsRow>

      <SettingsRow
        id={restoreMeta.id}
        title={restoreMeta.title}
        description={gt(
          "Adds what the backup has and this device does not. Items already here are skipped, so restoring the same file twice changes nothing.",
        )}
        control={
          <>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void handleFileChosen(file);
              }}
            />
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={!canImport || restoreBusy}
              onClick={() => fileInputRef.current?.click()}
            >
              {restoreState.kind === "checking" ? <T>Checking…</T> : <T>Choose backup file</T>}
            </Button>
          </>
        }
      >
        {restoreState.kind === "preview" || restoreState.kind === "applying" ? (
          <div
            data-silan-data-package-preview=""
            className="mt-2 flex flex-col gap-2 rounded-lg bg-silan-mist px-3 py-2.5 text-xs text-muted-foreground tabular-nums"
          >
            <p className="text-foreground">{restoreState.fileName}</p>
            {restoreState.preview.nothingToAdd ? (
              <p>
                <T>Everything in this backup is already on this device. Nothing to add.</T>
              </p>
            ) : (
              <p>
                {gt("Will add: {items}", {
                  items:
                    listEntities(restoreState.preview, "imported") ||
                    gt("{count, plural, one {{count} item} other {{count} items}}", {
                      count: restoreState.preview.totalImported,
                      $context: "silan data package count",
                    }),
                })}
              </p>
            )}
            {restoreState.preview.totalSkipped > 0 ? (
              <p>
                {gt("Already here, skipped: {items}", {
                  items:
                    listEntities(restoreState.preview, "skipped") ||
                    gt("{count, plural, one {{count} item} other {{count} items}}", {
                      count: restoreState.preview.totalSkipped,
                      $context: "silan data package count",
                    }),
                })}
              </p>
            ) : null}
            <div className="flex items-center justify-end gap-1.5">
              <Button
                type="button"
                variant="ghost-muted"
                size="sm"
                disabled={restoreState.kind === "applying"}
                onClick={() => setRestoreState({ kind: "idle" })}
              >
                <T>Cancel</T>
              </Button>
              {restoreState.preview.nothingToAdd ? null : (
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  disabled={restoreState.kind === "applying"}
                  onClick={() => void handleApply()}
                >
                  {restoreState.kind === "applying" ? (
                    <T>Restoring…</T>
                  ) : (
                    gt("Restore {count, plural, one {{count} item} other {{count} items}}", {
                      count: restoreState.preview.totalImported,
                      $context: "silan data package count",
                    })
                  )}
                </Button>
              )}
            </div>
          </div>
        ) : restoreState.kind === "applied" ? (
          <p role="status" className="mt-1 text-xs text-muted-foreground tabular-nums">
            {restoreState.preview.nothingToAdd
              ? gt("Restore finished. Nothing new was added.")
              : gt("Restore finished. Added: {items}", {
                  items:
                    listEntities(restoreState.preview, "imported") ||
                    gt("{count, plural, one {{count} item} other {{count} items}}", {
                      count: restoreState.preview.totalImported,
                      $context: "silan data package count",
                    }),
                })}
          </p>
        ) : restoreError !== null ? (
          <p role="alert" className="mt-1 text-xs text-destructive-foreground">
            {restoreError}
          </p>
        ) : null}
      </SettingsRow>

      <SettingsRow
        id={storageMeta.id}
        title={storageMeta.title}
        description={
          <span className="flex flex-col gap-1">
            <span>
              <T>Saved API keys and credentials are encrypted.</T>
            </span>
            <span>
              <T>
                Notes, conversations, and memories are not encrypted. Turn on disk encryption, such
                as FileVault or BitLocker.
              </T>
            </span>
          </span>
        }
      />
    </SettingsSection>
  );
}
