// @effect-diagnostics globalDate:off -- Database conversion stamps new blocks with the local clock.
import {
  ArrowDownUp,
  ArrowUpRight,
  Copy,
  List,
  Maximize2,
  Minimize2,
  Plus,
  SlidersHorizontal,
  Table,
  Trash2,
  X,
} from "lucide-react";
import { VIEW_KINDS } from "../../../schema.ts";
import { MenuDivider, MenuItem, MenuList } from "../../components/Menu.tsx";
import { Popover } from "../../components/Popover.tsx";
import { createId } from "../../core/ids.ts";
import { imeComposing } from "../../core/keyboard.ts";
import type {
  DatabaseConfig,
  DatabaseProperty,
  DatabaseView as View,
  DatabaseViewKind,
  NotePage,
  PropertyType,
  ViewSort,
} from "../../core/types.ts";
import type { AnchorRect } from "../../hooks/useAnchoredPosition.ts";
import { useNotesT } from "../../i18n/NotesLocale.tsx";
import type { WorkspaceDocument, WorkspaceMutation } from "../../platform/workspace-document.ts";
import { ordersBetween } from "../editor/editor-commands.ts";
import { databaseConvertible, databaseToBlocks } from "./convert.ts";
import {
  boardProperty,
  calendarProperty,
  duplicateView,
  groupableProperties,
  LOAD_LIMITS,
  loadLimit,
  PROPERTY_LABELS,
  PROPERTY_TYPES,
  removeView,
  withSorts,
} from "./database-model.ts";
import { shownName, shownPropertyName, shownViewKind, shownViewName } from "./database-labels.ts";
import { GallerySettings } from "./DatabaseListGalleryCalendarViews.tsx";
import { ViewIcon, type RowPlace } from "./DatabaseShared.tsx";
import { PropertyIcon, TypeIcon } from "./properties.tsx";
import { SortPanel, type SortColumn } from "./SortPanel.tsx";

export type DatabaseMenuState =
  | {
      kind: "sort" | "property" | "add-view" | "views" | "load-limit";
      anchor: AnchorRect;
    }
  | { kind: "view"; anchor: AnchorRect; viewId: string }
  | { kind: "row"; anchor: AnchorRect; rowId: string }
  | { kind: "reorder"; anchor: AnchorRect; ids: string[]; targetId: string; place: RowPlace }
  | { kind: "column"; column: string; anchor: AnchorRect | null };

export function DatabaseMenus({
  menu,
  setMenu,
  databaseId,
  variant,
  config,
  view,
  properties,
  allRows,
  sorts,
  sortColumns,
  document,
  authorDisplayName,
  peekPageId,
  closePeek,
  selectPage,
  archivePage,
  commitWrites,
  toast,
  saveConfig,
  saveView,
  openView,
  addView,
  changeLayout,
  addColumn,
  saveSorts,
  openRow,
  moveRows,
}: {
  menu: DatabaseMenuState | null;
  setMenu(next: DatabaseMenuState | null): void;
  databaseId: string;
  variant: "page" | "inline";
  config: DatabaseConfig;
  view: View;
  properties: DatabaseProperty[];
  allRows: readonly NotePage[];
  sorts: ViewSort[];
  sortColumns: SortColumn[];
  document: WorkspaceDocument | undefined;
  authorDisplayName: string | undefined;
  peekPageId: string | null;
  closePeek(): void;
  selectPage(id: string): void;
  archivePage(id: string): void;
  commitWrites(writes: WorkspaceMutation[]): void;
  toast(message: string, tone?: "info" | "error"): void;
  saveConfig(next: DatabaseConfig): void;
  saveView(next: View): void;
  openView(viewId: string): void;
  addView(kind: DatabaseViewKind): void;
  changeLayout(target: View, kind: DatabaseViewKind): void;
  addColumn(type: PropertyType, index: number): void;
  saveSorts(next: ViewSort[]): void;
  openRow(id: string, full?: boolean): void;
  moveRows(ids: string[], targetId: string, place: RowPlace, unsort: boolean): void;
}) {
  const t = useNotesT();
  const menuView =
    menu?.kind === "view" ? config.views.find((item) => item.id === menu.viewId) : undefined;
  const menuRow = menu?.kind === "row" ? allRows.find((row) => row.id === menu.rowId) : undefined;

  return (
    <>
      <Popover
        open={menu?.kind === "row" && Boolean(menuRow)}
        anchor={menu?.kind === "row" ? menu.anchor : null}
        placement="bottom-start"
        label={t("Row")}
        onDismiss={() => setMenu(null)}
      >
        {menuRow ? (
          <MenuList label={t("Row")} autoFocus>
            <MenuItem
              icon={<Maximize2 size={16} />}
              label={t("Open")}
              onSelect={() => {
                setMenu(null);
                openRow(menuRow.id);
              }}
            />
            <MenuDivider />
            <MenuItem
              icon={<Trash2 size={16} />}
              label={t("Delete")}
              tone="danger"
              onSelect={() => {
                setMenu(null);
                if (peekPageId === menuRow.id) closePeek();
                archivePage(menuRow.id);
              }}
            />
          </MenuList>
        ) : (
          <div />
        )}
      </Popover>

      <Popover
        open={menu?.kind === "reorder"}
        anchor={menu?.kind === "reorder" ? menu.anchor : null}
        placement="bottom-start"
        label={t("Sorted view")}
        onDismiss={() => setMenu(null)}
      >
        {menu?.kind === "reorder" ? (
          <MenuList label={t("Sorted view")} autoFocus>
            <MenuItem
              icon={<ArrowDownUp size={16} />}
              label={t("Remove sort and move")}
              onSelect={() => {
                setMenu(null);
                moveRows(menu.ids, menu.targetId, menu.place, true);
              }}
            />
            <MenuItem
              icon={<X size={16} />}
              label={t("Keep sort")}
              onSelect={() => setMenu(null)}
            />
          </MenuList>
        ) : (
          <div />
        )}
      </Popover>

      <Popover
        open={menu?.kind === "view" && Boolean(menuView)}
        anchor={menu?.kind === "view" ? menu.anchor : null}
        placement="bottom-start"
        role="dialog"
        label={t("View settings")}
        onDismiss={() => setMenu(null)}
      >
        {menuView ? (
          <div className="view-menu">
            {config.views.length > 1 ? (
              <input
                className="view-menu__name"
                value={shownName(menuView.name, t)}
                aria-label={t("View name")}
                data-history-field={`view:${menuView.id}`}
                data-page-id={databaseId}
                placeholder={shownViewKind(menuView.kind, t)}
                onChange={(event) => saveView({ ...menuView, name: event.target.value })}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !imeComposing(event)) setMenu(null);
                }}
              />
            ) : null}
            <MenuList label={t("View settings")} autoFocus={config.views.length <= 1}>
              <div className="menu__section-title">{t("Layout")}</div>
              {VIEW_KINDS.map((kind) => (
                <MenuItem
                  key={kind}
                  icon={<ViewIcon kind={kind} size={16} />}
                  label={shownViewKind(kind, t)}
                  selected={menuView.kind === kind}
                  onSelect={() => changeLayout(menuView, kind)}
                />
              ))}
              {menuView.kind === "board" && groupableProperties(properties).length > 1 ? (
                <>
                  <div className="menu__section-title">{t("Group by")}</div>
                  {groupableProperties(properties).map((property) => (
                    <MenuItem
                      key={property.id}
                      icon={<PropertyIcon property={property} />}
                      label={shownPropertyName(property, t)}
                      selected={boardProperty(menuView, properties)?.id === property.id}
                      onSelect={() => saveView({ ...menuView, group_by: property.id })}
                    />
                  ))}
                </>
              ) : null}
              {menuView.kind === "calendar" &&
              properties.filter((property) => property.type === "date").length > 1 ? (
                <>
                  <div className="menu__section-title">{t("Show by")}</div>
                  {properties
                    .filter((property) => property.type === "date")
                    .map((property) => (
                      <MenuItem
                        key={property.id}
                        icon={<PropertyIcon property={property} />}
                        label={shownPropertyName(property, t)}
                        selected={calendarProperty(menuView, properties)?.id === property.id}
                        onSelect={() => saveView({ ...menuView, date_by: property.id })}
                      />
                    ))}
                </>
              ) : null}
              {menuView.kind === "gallery" ? (
                <GallerySettings view={menuView} properties={properties} onChange={saveView} />
              ) : null}
              <MenuDivider />
              <MenuItem
                icon={<Copy size={16} />}
                label={t("Duplicate view")}
                onSelect={() => {
                  const copied = duplicateView(config, menuView.id, createId("view"));
                  if (!copied) return;
                  saveConfig(copied.config);
                  openView(copied.view.id);
                  setMenu(null);
                }}
              />
              {config.views.length > 1 ? (
                <MenuItem
                  icon={<Trash2 size={16} />}
                  label={t("Delete view")}
                  tone="danger"
                  onSelect={() => {
                    const next = removeView(config, menuView.id);
                    if (!next) return;
                    saveConfig(next);
                    setMenu(null);
                  }}
                />
              ) : (
                <MenuItem
                  icon={<Plus size={16} />}
                  label={t("Add a view")}
                  onSelect={() => {
                    if (menu?.anchor) setMenu({ kind: "add-view", anchor: menu.anchor });
                  }}
                />
              )}
              <MenuDivider />
              {menuView.kind === "table" ? (
                <MenuItem
                  icon={<Minimize2 size={16} />}
                  label={t("Minimal table")}
                  selected={Boolean(menuView.minimal)}
                  onSelect={() => saveView({ ...menuView, minimal: !menuView.minimal })}
                />
              ) : null}
              {variant === "inline" ? (
                <MenuItem
                  icon={<ArrowUpRight size={16} />}
                  label={t("Open as full page")}
                  onSelect={() => {
                    setMenu(null);
                    selectPage(databaseId);
                  }}
                />
              ) : null}
              {document
                ? (() => {
                    const convertible = databaseConvertible(document.state.pages, databaseId, t);
                    const turn = async (as: "table" | "list") => {
                      setMenu(null);
                      if (!authorDisplayName) return;
                      const release = await document.loadSubtree(databaseId);
                      const done = databaseToBlocks(
                        document.state.pages,
                        databaseId,
                        as,
                        view,
                        {
                          page: (kind) => createId(kind),
                          block: () => createId("block"),
                          property: () => createId("property"),
                          view: () => createId("view"),
                          column: () => createId("col"),
                          row: () => createId("row"),
                        },
                        { now: new Date().toISOString(), author: authorDisplayName },
                        ordersBetween,
                        t,
                      );
                      if ("refusal" in done) toast(done.refusal, "error");
                      else commitWrites(done.mutations);
                      release();
                    };
                    if (convertible.table && convertible.list) return null;
                    return (
                      <>
                        <div className="menu__section-title">{t("Turn into")}</div>
                        {convertible.table ? null : (
                          <MenuItem
                            icon={<Table size={16} />}
                            label={t("Table")}
                            onSelect={() => void turn("table")}
                          />
                        )}
                        {convertible.list ? null : (
                          <MenuItem
                            icon={<List size={16} />}
                            label={t("List")}
                            onSelect={() => void turn("list")}
                          />
                        )}
                      </>
                    );
                  })()
                : null}
            </MenuList>
          </div>
        ) : (
          <div />
        )}
      </Popover>

      <Popover
        open={menu?.kind === "views"}
        anchor={menu?.kind === "views" ? menu.anchor : null}
        placement="bottom-start"
        label={t("Views")}
        onDismiss={() => setMenu(null)}
      >
        <MenuList label={t("Views")} autoFocus>
          <div className="menu__section-title">{t("Views")}</div>
          {config.views.map((item) => (
            <MenuItem
              key={item.id}
              icon={<ViewIcon kind={item.kind} size={16} />}
              label={shownViewName(item, t)}
              selected={item.id === view.id}
              onSelect={() => {
                openView(item.id);
                setMenu(null);
              }}
            />
          ))}
          <MenuDivider />
          <MenuItem
            icon={<SlidersHorizontal size={16} />}
            label={t("Edit this view")}
            onSelect={() => {
              if (menu?.anchor) setMenu({ kind: "view", viewId: view.id, anchor: menu.anchor });
            }}
          />
          <MenuItem
            icon={<Plus size={16} />}
            label={t("Add a view")}
            onSelect={() => {
              if (menu?.anchor) setMenu({ kind: "add-view", anchor: menu.anchor });
            }}
          />
        </MenuList>
      </Popover>

      <Popover
        open={menu?.kind === "add-view"}
        anchor={menu?.kind === "add-view" ? menu.anchor : null}
        placement="bottom-start"
        label={t("Add a view")}
        onDismiss={() => setMenu(null)}
      >
        <MenuList label={t("Add a view")} autoFocus>
          <div className="menu__section-title">{t("Add a view")}</div>
          {VIEW_KINDS.map((kind) => (
            <MenuItem
              key={kind}
              icon={<ViewIcon kind={kind} size={16} />}
              label={shownViewKind(kind, t)}
              onSelect={() => addView(kind)}
            />
          ))}
        </MenuList>
      </Popover>

      <Popover
        open={menu?.kind === "sort"}
        anchor={menu?.kind === "sort" ? menu.anchor : null}
        placement="bottom-end"
        label={t("Sort")}
        onDismiss={() => setMenu(null)}
      >
        {sorts.length ? (
          <SortPanel sorts={sorts} columns={sortColumns} onChange={saveSorts} />
        ) : (
          <MenuList label={t("Sort by")} autoFocus>
            <div className="menu__section-title">{t("Sort by")}</div>
            {sortColumns.map((column) => (
              <MenuItem
                key={column.id}
                icon={column.icon}
                label={column.label}
                onSelect={() =>
                  saveView(withSorts(view, [{ property_id: column.id, direction: "asc" }]))
                }
              />
            ))}
          </MenuList>
        )}
      </Popover>

      <Popover
        open={menu?.kind === "load-limit"}
        anchor={menu?.kind === "load-limit" ? menu.anchor : null}
        placement="bottom-start"
        label={t("Load limit")}
        onDismiss={() => setMenu(null)}
      >
        <MenuList label={t("Load limit")} autoFocus>
          <div className="menu__section-title">{t("Load limit")}</div>
          {LOAD_LIMITS.map((count) => (
            <MenuItem
              key={count}
              label={t("{count} pages", { count })}
              selected={loadLimit(view) === count}
              onSelect={() => {
                saveView({ ...view, load_limit: count });
                setMenu(null);
              }}
            />
          ))}
        </MenuList>
      </Popover>

      <Popover
        open={menu?.kind === "property"}
        anchor={menu?.kind === "property" ? menu.anchor : null}
        placement="bottom-start"
        label={t("Add property")}
        onDismiss={() => setMenu(null)}
      >
        <MenuList label={t("Property type")} autoFocus>
          {PROPERTY_TYPES.map((type) => (
            <MenuItem
              key={type}
              icon={<TypeIcon type={type} />}
              label={t(PROPERTY_LABELS[type])}
              onSelect={() => addColumn(type, properties.length)}
            />
          ))}
        </MenuList>
      </Popover>
    </>
  );
}
