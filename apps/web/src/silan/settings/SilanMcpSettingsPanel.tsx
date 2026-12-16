import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { SilanConfigureMcpInput } from "@t3tools/contracts/silan/mcp";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { PlusIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import { useId, useState } from "react";

import { useSettingsScope } from "../../components/settings/SettingsScopeContext";
import {
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "../../components/settings/settingsLayout";
import { useSearchableSetting } from "../../components/settings/settingsSearch";
import { SilanConfirmDialog } from "../../components/silan/SilanConfirmDialog";
import { showSilanUndoToast } from "../../components/silan/silanUndoToast";
import { Button, InlineButton } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Textarea } from "../../components/ui/textarea";
import { cn } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  mcpToolAccessPatch,
  resolveMcpToolAccessMode,
  summarizeMcpServerTools,
  type SilanMcpToolAccessMode,
} from "./silanMcp.logic";
import "./silanSettings.css";

const decodeInput = Schema.decodeUnknownOption(SilanConfigureMcpInput);

export function SilanMcpSettingsPanel() {
  const { environment, scope } = useSettingsScope();
  const gt = useGT();

  if (!environment) {
    return (
      <SettingsPageContainer>
        <p className="text-sm text-muted-foreground">
          {scope.kind === "environment"
            ? gt("Reconnect {label} to manage its MCP servers.", { label: scope.label })
            : gt("Connect a computer to configure external MCP tools.")}
        </p>
      </SettingsPageContainer>
    );
  }

  return (
    <SettingsPageContainer>
      <EnvironmentSilanMcpSettings
        key={environment.environmentId}
        environmentId={environment.environmentId}
      />
    </SettingsPageContainer>
  );
}

function EnvironmentSilanMcpSettings({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const supported = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.silanMcpSettings === true,
  );
  const canEdit = useAtomValue(silan.configureMcp.permissionAtom(environmentId));

  if (!supported) {
    return (
      <SettingsSection id={setting("silan-mcp").id} title={gt("Connected MCP servers")}>
        <SettingsRow
          title={gt("External tools unavailable")}
          description={gt("This machine does not expose Silan MCP configuration yet.")}
        />
      </SettingsSection>
    );
  }

  if (!canEdit) {
    return (
      <SettingsSection id={setting("silan-mcp").id} title={gt("Connected MCP servers")}>
        <SettingsRow
          title={gt("Limited permissions")}
          description={gt("This session does not have permission to manage Silan MCP servers.")}
        />
      </SettingsSection>
    );
  }

  return <SilanMcpServersBody environmentId={environmentId} />;
}

function SilanMcpServersBody({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const id = useId();
  const setting = useSearchableSetting();
  const catalogAtom = silan.mcpSettingsAtom(environmentId);
  const catalog = useAtomValue(catalogAtom);
  const refresh = useAtomRefresh(catalogAtom);
  const configure = useAtomCommand(silan.configureMcp, { reportFailure: false });

  const [showAddForm, setShowAddForm] = useState(false);
  const [transport, setTransport] = useState<"http" | "stdio">("http");
  const [expandedServerIds, setExpandedServerIds] = useState<ReadonlySet<string>>(() => new Set());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<"validation" | "operation" | null>(null);
  const [pendingRemoval, setPendingRemoval] = useState<{
    readonly id: string;
    readonly name: string;
    readonly toolCount: number;
  } | null>(null);

  const transports = { http: gt("HTTP"), stdio: gt("Stdio") };
  const accessLabels: Record<SilanMcpToolAccessMode, string> = {
    readOnly: gt("Read only"),
    readWrite: gt("Read & write"),
    disabled: gt("Disabled", { $context: "silan mcp tool access" }),
  };

  const toggleExpanded = (serverId: string) => {
    setExpandedServerIds((prev) => {
      const next = new Set(prev);
      if (next.has(serverId)) next.delete(serverId);
      else next.add(serverId);
      return next;
    });
  };

  const change = async (input: SilanConfigureMcpInput) => {
    if (pending) return false;
    setPending(true);
    setError(null);
    const result = await configure({ environmentId, input });
    setPending(false);
    if (result._tag === "Failure") {
      setError("operation");
      return false;
    }
    return true;
  };

  return (
    <>
      <SettingsSection
        id={setting("silan-mcp").id}
        title={gt("Connected MCP servers")}
        headerAction={
          <span className="text-xs">
            <InlineButton
              tone="default"
              disabled={pending}
              onClick={() => {
                setError(null);
                setShowAddForm((open) => !open);
              }}
            >
              <PlusIcon className="size-3.5" aria-hidden="true" />
              <T>Add MCP server…</T>
            </InlineButton>
          </span>
        }
      >
        {showAddForm ? (
          <form
            className="space-y-3 px-3 py-4 sm:px-4"
            onSubmit={(event) => {
              event.preventDefault();
              const form = event.currentTarget;
              const data = new FormData(form);
              const text = (key: string) => String(data.get(key) ?? "").trim();
              const secret = String(data.get("secret") ?? "");
              const args = String(data.get("args") ?? "");
              const input = decodeInput({
                action: "add",
                permission: text("permission"),
                name: text("displayName"),
                transport:
                  transport === "http"
                    ? { kind: "http", url: text("url") }
                    : {
                        kind: "stdio",
                        command: text("command"),
                        args: args
                          ? args
                              .split(/\r?\n/u)
                              .map((line) => line.trim())
                              .filter(Boolean)
                          : [],
                        ...(text("secretEnv") ? { secretEnv: text("secretEnv") } : {}),
                      },
                ...(secret ? { secret } : {}),
              });
              if (input._tag === "None") {
                setError("validation");
                return;
              }
              void change(input.value).then((saved) => {
                if (saved) {
                  form.reset();
                  setShowAddForm(false);
                }
              });
            }}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor={`${id}-name`}>
                  <T>Server name</T>
                </Label>
                <Input
                  id={`${id}-name`}
                  name="displayName"
                  size="sm"
                  required
                  maxLength={80}
                  disabled={pending}
                  placeholder="GitHub"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${id}-transport`}>
                  <T>Transport</T>
                </Label>
                <Select
                  items={transports}
                  value={transport}
                  onValueChange={(next) => {
                    if (next === "http" || next === "stdio") setTransport(next);
                  }}
                  disabled={pending}
                >
                  <SelectTrigger id={`${id}-transport`} size="sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="http">{transports.http}</SelectItem>
                    <SelectItem value="stdio">{transports.stdio}</SelectItem>
                  </SelectPopup>
                </Select>
              </div>
              {transport === "http" ? (
                <div className="space-y-1 sm:col-span-2">
                  <Label htmlFor={`${id}-url`}>
                    <T>Server URL</T>
                  </Label>
                  <Input
                    id={`${id}-url`}
                    name="url"
                    type="url"
                    size="sm"
                    required
                    maxLength={2048}
                    disabled={pending}
                    placeholder="https://api.githubcopilot.com/mcp/"
                  />
                </div>
              ) : (
                <>
                  <div className="space-y-1">
                    <Label htmlFor={`${id}-command`}>
                      <T>Command</T>
                    </Label>
                    <Input
                      id={`${id}-command`}
                      name="command"
                      size="sm"
                      required
                      maxLength={512}
                      disabled={pending}
                      placeholder="npx"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor={`${id}-secret-env`}>
                      <T>Secret environment variable</T>
                    </Label>
                    <Input
                      id={`${id}-secret-env`}
                      name="secretEnv"
                      size="sm"
                      maxLength={128}
                      disabled={pending}
                    />
                  </div>
                  <div className="space-y-1 sm:col-span-2">
                    <Label htmlFor={`${id}-args`}>
                      <T>Arguments, one per line</T>
                    </Label>
                    <Textarea id={`${id}-args`} name="args" rows={2} disabled={pending} />
                  </div>
                </>
              )}
              <div className="space-y-1 sm:col-span-2">
                <Label htmlFor={`${id}-secret`}>
                  {transport === "http" ? gt("Bearer token") : gt("Secret value")}
                </Label>
                <Input
                  id={`${id}-secret`}
                  name="secret"
                  type="password"
                  size="sm"
                  autoComplete="new-password"
                  maxLength={4096}
                  disabled={pending}
                />
              </div>
            </div>
            <fieldset className="space-y-2 text-xs" disabled={pending}>
              <legend>
                <T>Choose which tools to enable</T>
              </legend>
              <label className="flex items-center gap-2">
                <input type="radio" name="permission" value="readOnly" required />
                <T>Read only</T>
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" name="permission" value="approveWrites" required />
                <T>Read and request approval for each write</T>
              </label>
              <p className="text-muted-foreground">
                <T>
                  Writes can change external data or send messages. Review each request before it
                  runs. Up to eight tools can be enabled across servers.
                </T>
              </p>
            </fieldset>
            <div className="flex items-center gap-2">
              <Button type="submit" size="sm" disabled={pending}>
                <T>Add server</T>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={pending}
                onClick={() => {
                  setShowAddForm(false);
                  setError(null);
                }}
              >
                <T>Cancel</T>
              </Button>
            </div>
          </form>
        ) : null}

        {error ? (
          <div className="px-3 py-2.5 text-xs text-destructive-foreground sm:px-4" role="alert">
            {error === "validation" ? (
              <T>Check the server name, URL or command, and environment variable name.</T>
            ) : (
              <T>Could not update MCP server configuration. Check the connection and try again.</T>
            )}
          </div>
        ) : null}

        {AsyncResult.isInitial(catalog) || (catalog.waiting && !AsyncResult.isSuccess(catalog)) ? (
          <SettingsRow title={gt("Loading MCP servers…")} />
        ) : AsyncResult.isFailure(catalog) ? (
          <SettingsRow
            title={gt("Could not load MCP servers")}
            description={gt("The MCP catalog query did not complete.")}
            control={
              <Button size="sm" variant="outline" onClick={refresh}>
                <T>Try again</T>
              </Button>
            }
          />
        ) : catalog.value.servers.length === 0 ? (
          <SettingsRow title={gt("No MCP servers")} />
        ) : (
          catalog.value.servers.map((server) => {
            const counts = summarizeMcpServerTools(server.tools);
            const expanded = expandedServerIds.has(server.id);
            const ready = server.status === "ready";
            const summaryText = ready
              ? gt(
                  "{transport} · {total} tools · {readOnly} read only / {readWrite} read & write / {disabled} disabled",
                  {
                    transport: transports[server.transport],
                    total: counts.total,
                    readOnly: counts.readOnly,
                    readWrite: counts.readWrite,
                    disabled: counts.disabled,
                  },
                )
              : gt("{transport} · Process or endpoint unreachable", {
                  transport: transports[server.transport],
                });

            return (
              <SettingsRow
                key={server.id}
                title={server.name}
                description={summaryText}
                control={
                  <div className="flex flex-wrap items-center gap-3 text-xs">
                    {ready ? (
                      <span className="inline-flex items-center gap-1.5 font-medium text-silan-ok-foreground">
                        <span className="size-1.5 rounded-full bg-silan-ok" aria-hidden="true" />
                        <T>Available</T>
                      </span>
                    ) : (
                      <span className="font-medium text-destructive-foreground">
                        <T>Disconnected</T>
                      </span>
                    )}

                    {server.tools.length > 0 ? (
                      <InlineButton
                        tone="default"
                        aria-expanded={expanded}
                        onClick={() => toggleExpanded(server.id)}
                      >
                        <T context="silan mcp">Permissions</T>
                      </InlineButton>
                    ) : null}

                    <InlineButton
                      tone={ready ? "muted" : "default"}
                      disabled={pending || catalog.waiting}
                      onClick={() => void change({ action: "refresh", serverId: server.id })}
                    >
                      <T>Restart</T>
                    </InlineButton>

                    <InlineButton
                      tone="destructive"
                      disabled={pending || catalog.waiting}
                      onClick={() =>
                        setPendingRemoval({
                          id: server.id,
                          name: server.name,
                          toolCount: counts.total,
                        })
                      }
                    >
                      <T>Remove</T>
                    </InlineButton>
                  </div>
                }
              >
                {expanded && server.tools.length > 0 ? (
                  <div className="mt-2 divide-y divide-border/60 rounded-lg bg-background px-3 py-1 ring-1 ring-inset ring-border">
                    {server.tools.map((tool) => {
                      const mode = resolveMcpToolAccessMode(tool);
                      const rowDisabled = pending || catalog.waiting || !ready;
                      return (
                        <div
                          key={tool.name}
                          className="flex flex-wrap items-center justify-between gap-3 py-2 text-xs"
                        >
                          <code
                            data-silan-settings-mono=""
                            className="min-w-0 truncate text-foreground"
                          >
                            {tool.name}
                          </code>
                          <div
                            role="radiogroup"
                            aria-label={gt("Access for {tool}", { tool: tool.name })}
                            className="inline-flex items-center gap-2"
                          >
                            {(["readOnly", "readWrite", "disabled"] as const).map((candidate) => {
                              const selected = mode === candidate;
                              const optionDisabled =
                                rowDisabled || (candidate === "readOnly" && tool.requiresWrite);
                              return (
                                <button
                                  key={candidate}
                                  type="button"
                                  role="radio"
                                  aria-checked={selected}
                                  disabled={optionDisabled}
                                  onClick={() => {
                                    if (selected) return;
                                    const patch = mcpToolAccessPatch(tool, candidate);
                                    void change({
                                      action: "setTool",
                                      serverId: server.id,
                                      tool: tool.name,
                                      enabled: patch.enabled,
                                      category: patch.category,
                                    });
                                  }}
                                  className={cn(
                                    "cursor-pointer pb-0.5 transition-colors focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-40",
                                    selected
                                      ? "border-b-2 border-primary font-medium text-foreground"
                                      : "border-b-2 border-transparent text-muted-foreground hover:text-foreground",
                                  )}
                                >
                                  {accessLabels[candidate]}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </SettingsRow>
            );
          })
        )}
      </SettingsSection>

      <SilanConfirmDialog
        open={pendingRemoval !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPendingRemoval(null);
        }}
        title={gt('Remove "{name}"?', { name: pendingRemoval?.name ?? "" })}
        consequence={
          pendingRemoval && pendingRemoval.toolCount > 0
            ? gt(
                "This disconnects the external tool and clears {count, plural, one {# configured tool permission} other {# configured tool permissions}}. You will need to set it up again to reconnect.",
                { count: pendingRemoval.toolCount },
              )
            : gt(
                "This disconnects the external tool and clears its saved configuration. You will need to set it up again to reconnect.",
              )
        }
        confirmLabel={gt("Remove server")}
        pendingLabel={gt("Removing…")}
        fallbackError={gt("Could not remove this MCP server. Check the connection and try again.")}
        onConfirm={async () => {
          if (!pendingRemoval) return false;
          const target = pendingRemoval;
          const result = await configure({
            environmentId,
            input: { action: "remove", serverId: target.id },
          });
          if (result._tag === "Failure") {
            return false;
          }
          showSilanUndoToast({
            message: gt('Removed "{name}"', { name: target.name }),
            durationMs: 3_000,
          });
          return true;
        }}
      />
    </>
  );
}
