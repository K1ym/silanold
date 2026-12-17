/* oxlint-disable react/exhaustive-effect-dependencies, react/refs, react/set-state-in-effect -- Database toolbar coordinates DOM scroll measurements and column menu anchors. */
// @effect-diagnostics globalDate:off globalTimers:off -- Browser database view uses local dates and focus timers.
import {
  ArrowDown,
  ArrowDownAZ,
  ArrowUp,
  ArrowUpRight,
  ChevronDown,
  ChevronsLeft,
  ChevronsRight,
  Filter,
  MoreHorizontal,
  Plus,
  Search,
} from "lucide-react";
import {
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { Tooltip } from "../../components/Tooltip.tsx";
import { useUi } from "../../app/ui-context.tsx";
import { useReading } from "../../app/useReading.ts";
import { useWorkspace, type PagePatch } from "../../app/workspace-context.tsx";
import { sameItems, usePage, useWorkspaceState } from "../../app/workspace-store.ts";
import { trashWrites } from "../../app/page-rows.ts";
import { createId } from "../../core/ids.ts";
import { isoDate } from "../../core/inline-content.ts";
import { imeComposing } from "../../core/keyboard.ts";
import { bareRows, spaceOfPage } from "../../core/page-tree.ts";
import { titleFields } from "../../core/title.ts";
import type {
  DatabaseConfig,
  DatabaseProperty,
  DatabaseView as View,
  DatabaseViewKind,
  InlineContent,
  NotePage,
  OptionColor,
  PropertyType,
  PropertyValue,
  ViewFilterGroup,
  ViewSort,
} from "../../core/types.ts";
import { pointRect, rectOf, type AnchorRect } from "../../hooks/useAnchoredPosition.ts";
import { useRovingFocus } from "../../hooks/useRovingFocus.ts";
import { useNotesT } from "../../i18n/NotesLocale.tsx";
import { pagePatchWrites } from "../../model/actions.ts";
import type { WorkspaceMutation } from "../../platform/workspace-document.ts";
import { useHomedCovers } from "../editor/CoverImage.tsx";
import {
  activeView,
  addStatusOption,
  boardProperty,
  calendarProperty,
  cardPreview,
  cardProperties,
  changePropertyType,
  changeViewKind,
  columnWraps,
  copiedColumn,
  createView,
  databaseRows,
  defaultOperatorFor,
  duplicateProperty,
  filterable as canFilterBy,
  insertProperty,
  loadLimit,
  moveProperty,
  moveStatusOption,
  PROPERTY_LABELS,
  propertyOptions,
  recolorOption,
  recolorStatusOption,
  removeProperty,
  removeStatusOption,
  renameProperty,
  renameStatusOption,
  reorderedRows,
  rowValues,
  setDefaultStatus,
  setPropertyIcon,
  sortable,
  sortByColumn,
  TITLE_COLUMN,
  titleName,
  viewFilters,
  viewRows,
  viewRowsAfter,
  viewSorts,
  withColumnWidth,
  withColumnWrap,
  withFilters,
  withOption,
  withSorts,
  withView,
  type RowWrite,
} from "./database-model.ts";
import { BoardLayout } from "./DatabaseBoardView.tsx";
import { shownName, shownPropertyName, shownTitleName, shownViewName } from "./database-labels.ts";
import { DatabaseFilterBar } from "./DatabaseFilterBar.tsx";
import { CalendarLayout, GalleryLayout, ListLayout } from "./DatabaseListGalleryCalendarViews.tsx";
import { DatabaseMenus, type DatabaseMenuState } from "./DatabaseMenus.tsx";
import {
  ViewIcon,
  type CardEditing,
  type LayoutProps,
  type RenameCaret,
  type RowPlace,
  type RowRenaming,
} from "./DatabaseShared.tsx";
import { TableLayout } from "./DatabaseTableView.tsx";
import { useHomedImages } from "./ImageProperty.tsx";
import { PropertyIcon, TitleIcon } from "./properties.tsx";
import { provideIcons } from "./property-icon-store.ts";
import * as columnIcons from "./property-icons.tsx";
import { PropertyMenu } from "./PropertyMenu.tsx";
import type { SortColumn } from "./SortPanel.tsx";
import type { StatusEditing } from "./StatusOptions.tsx";

export { ViewIcon } from "./DatabaseShared.tsx";

provideIcons(columnIcons);

function revealColumn(head: HTMLElement): void {
  const wrap = head.closest<HTMLElement>(".db__table-wrap");
  if (!wrap) return;
  const pinned = wrap.querySelector<HTMLElement>("th.db__name")?.offsetWidth ?? 0;
  const left = head.offsetLeft;
  const right = left + head.offsetWidth;
  if (left < wrap.scrollLeft + pinned) wrap.scrollLeft = Math.max(0, left - pinned);
  else if (right > wrap.scrollLeft + wrap.clientWidth) wrap.scrollLeft = right - wrap.clientWidth;
}

export function DatabaseView({
  databaseId,
  variant,
  readOnly: heldReadOnly = false,
  title,
}: {
  databaseId: string;
  variant: "page" | "inline";
  readOnly?: boolean | undefined;
  title?: ReactNode;
}) {
  const {
    document,
    preferences,
    setPreference,
    updatePage: writePage,
    createPage,
    selectPage,
    archivePage,
    canEdit,
    commitWrites,
    platform,
  } = useWorkspace();
  const t = useNotesT();
  useReading(`rows:${databaseId}`, (opened) => opened.openRows(databaseId));
  const { peekPageId, openPeek, closePeek, toast } = useUi();
  const readOnly = heldReadOnly || !canEdit(databaseId);
  const updatePage = (pageId: string, patch: PagePatch) => {
    if (!readOnly) writePage(pageId, patch);
  };
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [menu, setMenu] = useState<DatabaseMenuState | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [filterBarOpen, setFilterBarOpen] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; caret: RenameCaret } | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const viewTabs = useRovingFocus<HTMLDivElement>({ items: "[role=tab]", activate: true });
  const panelId = useId();
  const rootRef = useRef<HTMLDivElement | null>(null);

  const database = usePage(databaseId);
  const allPages = useWorkspaceState((state) => state.pages);
  const allRows = useWorkspaceState((state) => databaseRows(state.pages, databaseId), sameItems);
  const bareIds = useWorkspaceState((state) => {
    const bare = bareRows(state.pages);
    return databaseRows(state.pages, databaseId)
      .filter((row) => bare.has(row.id))
      .map((row) => row.id);
  }, sameItems);
  const bare = useMemo(() => new Set(bareIds), [bareIds]);
  const peeked = useWorkspaceState((state) => {
    const row = peekPageId ? state.pages[peekPageId] : undefined;
    return row && row.parent_id === databaseId && !row.archived ? row.id : null;
  });
  const config = database?.database;
  const view = config ? activeView(config, preferences.database_views[databaseId]) : null;
  const properties = useMemo(() => config?.properties ?? [], [config]);
  const space = useWorkspaceState((state) => spaceOfPage(state.pages, databaseId));
  useHomedImages(allRows, properties, space);
  useHomedCovers(allRows, space);

  const shownRef = useRef<{
    allRows: readonly NotePage[];
    view: View;
    properties: DatabaseProperty[];
    query: string;
    rows: NotePage[];
  } | null>(null);
  const rows = useMemo(() => {
    if (!config || !view) return [];
    const last = shownRef.current;
    const kept =
      last && last.view === view && last.properties === properties && last.query === deferredQuery
        ? viewRowsAfter(last.allRows, last.rows, allRows, view, properties, deferredQuery, allPages)
        : null;
    const next = kept ?? viewRows(allRows, view, properties, deferredQuery, allPages);
    shownRef.current = { allRows, view, properties, query: deferredQuery, rows: next };
    return next;
  }, [allPages, allRows, config, deferredQuery, properties, view]);

  const viewId = view?.id;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the active view tab visible inside its horizontal strip.
  useEffect(() => {
    const strip = rootRef.current?.querySelector<HTMLElement>(".db__views");
    const tab = strip?.querySelector<HTMLElement>(".view-tab.is-active");
    if (!strip || !tab) return;
    const left = tab.offsetLeft - strip.offsetLeft;
    const right = left + tab.offsetWidth;
    if (left < strip.scrollLeft) strip.scrollLeft = left - 8;
    else if (right > strip.scrollLeft + strip.clientWidth)
      strip.scrollLeft = right - strip.clientWidth + 8;
  }, [viewId, config?.views.length]);

  const pendingColumn = menu?.kind === "column" && !menu.anchor ? menu.column : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Measure newly inserted column headers before anchoring their popover menu.
  useLayoutEffect(() => {
    if (!pendingColumn) return;
    const head = rootRef.current?.querySelector<HTMLElement>(
      `th[data-column="${CSS.escape(pendingColumn)}"]`,
    );
    if (head) {
      revealColumn(head);
      setMenu({ kind: "column", column: pendingColumn, anchor: rectOf(head) });
    } else if (properties.some((property) => property.id === pendingColumn)) {
      setMenu(null);
    }
  }, [pendingColumn, properties]);

  const columnMenu =
    menu?.kind === "column" && menu.anchor ? { column: menu.column, anchor: menu.anchor } : null;
  const menuColumn = columnMenu?.column ?? null;
  const columnGone = Boolean(
    menuColumn &&
    menuColumn !== TITLE_COLUMN &&
    !properties.some((property) => property.id === menuColumn),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Dismiss an open column menu when its property is removed.
  useEffect(() => {
    if (columnGone) setMenu(null);
  }, [columnGone]);

  if (!database || !config || !view) return null;

  const activeFilters = viewFilters(view, properties);
  const activeFilterCount = activeFilters.rules.length;
  const showFilterBar = !minimizedCheck(view) && (filterBarOpen || activeFilterCount > 0);
  const titleLabel = shownTitleName(config, t);
  const sortColumns: SortColumn[] = [
    { id: TITLE_COLUMN, label: titleLabel, icon: <TitleIcon icon={config.title_icon} /> },
    ...properties.filter(sortable).map((property) => ({
      id: property.id,
      label: shownPropertyName(property, t),
      icon: <PropertyIcon property={property} />,
    })),
  ];
  const sorts = viewSorts(view, properties);
  const sortNames = sorts.map(
    (sort) => sortColumns.find((column) => column.id === sort.property_id)?.label ?? "",
  );
  const sortLabel = sorts.length > 1 ? t("{count} sorts", { count: sorts.length }) : sortNames[0];
  const sortTitle = sorts.length
    ? t("Sorted by {names}", {
        names: sortNames.reduce((first, next) => t("{first}, then {next}", { first, next })),
      })
    : t("Sort");
  const menuProperty =
    menuColumn && menuColumn !== TITLE_COLUMN
      ? properties.find((property) => property.id === menuColumn)
      : undefined;
  const newPropertyId = () => createId("property");
  const minimal = view.kind === "table" && Boolean(view.minimal);
  const quiet =
    minimal &&
    variant === "inline" &&
    !menu &&
    !searchOpen &&
    !query &&
    activeFilterCount === 0 &&
    !filterBarOpen;
  const minimized = Boolean(view.tools_minimized);

  const saveConfig = (next: DatabaseConfig) => updatePage(databaseId, { database: next });
  const saveView = (next: View) => saveConfig(withView(config, next));
  const saveFilters = (next: ViewFilterGroup) => saveView(withFilters(view, next));
  const openView = (nextViewId: string) =>
    setPreference("database_views", { ...preferences.database_views, [databaseId]: nextViewId });

  const foldTools = () => {
    if (!minimized) {
      setQuery("");
      setSearchOpen(false);
      setFilterBarOpen(false);
    }
    saveView({ ...view, tools_minimized: !minimized });
  };

  const toggleFilterBar = () => {
    if (filterBarOpen && activeFilterCount === 0) {
      setFilterBarOpen(false);
      return;
    }
    setFilterBarOpen((open) => {
      const next = !open;
      if (next && activeFilterCount === 0 && !readOnly) {
        const firstProp = properties.find(canFilterBy);
        const targetId = firstProp?.id ?? TITLE_COLUMN;
        const targetType = firstProp?.type ?? "title";
        const defaultValue =
          firstProp?.type === "checkbox"
            ? "true"
            : firstProp &&
                (firstProp.type === "status" ||
                  firstProp.type === "select" ||
                  firstProp.type === "multi_select")
              ? (propertyOptions(firstProp)[0] ?? "")
              : "";
        saveFilters({
          combinator: "and",
          rules: [
            {
              id: createId("filter"),
              property_id: targetId,
              operator: defaultOperatorFor(targetType),
              value: defaultValue,
            },
          ],
        });
      }
      return next;
    });
  };

  const addView = (kind: DatabaseViewKind) => {
    const created = createView(createId("view"), kind, config, newPropertyId);
    saveConfig(created.config);
    openView(created.view.id);
    setMenu(null);
  };

  const changeLayout = (target: View, kind: DatabaseViewKind) => {
    saveConfig(changeViewKind(target, kind, config, newPropertyId).config);
  };

  const setProperty = (row: NotePage, propertyId: string, value: PropertyValue) =>
    updatePage(row.id, rowValues(row, { [propertyId]: value }));
  const addOption = (propertyId: string, name: string) => {
    if (!readOnly) saveConfig(withOption(config, propertyId, name));
  };
  const recolor = (propertyId: string, name: string, color: OptionColor) => {
    if (!readOnly) saveConfig(recolorOption(config, propertyId, name, color));
  };

  const addRow = (
    values: Record<string, PropertyValue> = {},
    open: "peek" | "cell" | "card" = view.kind === "table" || view.kind === "list"
      ? "cell"
      : "peek",
  ) => {
    if (readOnly) return;
    const id = createPage(databaseId, "document", { select: false });
    if (!id) return;
    const seeded: Record<string, PropertyValue> = { ...values };
    if (activeFilters.combinator === "and") {
      for (const rule of activeFilters.rules) {
        if (rule.property_id === TITLE_COLUMN || rule.property_id in seeded || !rule.value)
          continue;
        const prop = properties.find((p) => p.id === rule.property_id);
        if (!prop) continue;
        if (
          rule.operator === "eq" &&
          (prop.type === "status" || prop.type === "select" || prop.type === "checkbox")
        ) {
          seeded[prop.id] = rule.value === "true" || prop.type !== "checkbox" ? rule.value : "";
        } else if (
          rule.operator === "contains" &&
          (prop.type === "multi_select" || prop.type === "relation")
        ) {
          seeded[prop.id] = [rule.value];
        }
      }
    }
    if (view.kind === "calendar") {
      const date = calendarProperty(view, properties);
      if (date && !(date.id in seeded)) seeded[date.id] = isoDate(new Date());
    }
    const created = document?.state.pages[id];
    if (created && Object.keys(seeded).length) {
      updatePage(created.id, rowValues(created, seeded));
    }
    if (open === "cell" || open === "card") setRenaming({ id, caret: "end" });
    else openPeek(id);
  };

  const addColumn = (type: PropertyType, index: number) => {
    if (readOnly) return;
    const made = insertProperty(config, newPropertyId(), type, index);
    saveConfig(made.config);
    setMenu({ kind: "column", column: made.property.id, anchor: null });
  };

  const insertColumn = (column: string, side: "left" | "right") => {
    const at =
      column === TITLE_COLUMN ? 0 : properties.findIndex((property) => property.id === column);
    if (at < 0) return;
    addColumn("text", column === TITLE_COLUMN || side === "left" ? at : at + 1);
  };

  const duplicateColumn = (propertyId: string) => {
    if (readOnly) return;
    const copied = duplicateProperty(config, propertyId, newPropertyId());
    if (!copied) return;
    saveConfig(copied.config);
    for (const { id, patch } of copiedColumn(allRows, propertyId, copied.property))
      updatePage(id, patch);
  };

  const saveSorts = (next: ViewSort[]) => {
    saveView(withSorts(view, next));
    if (!next.length) setMenu(null);
  };

  const writeRows = (propertyId: string, writes: RowWrite[]) => {
    const byId = new Map(allRows.map((row) => [row.id, row]));
    for (const write of writes) {
      const row = byId.get(write.rowId);
      if (row) setProperty(row, propertyId, write.value);
    }
  };
  const statusEditing = (propertyId: string): StatusEditing => ({
    add: (group, name) => {
      const made = readOnly
        ? null
        : addStatusOption(config, propertyId, group, name, createId("status"));
      if (made) saveConfig(made.config);
      return Boolean(made);
    },
    rename: (optionId, name) => {
      const renamed = readOnly
        ? null
        : renameStatusOption(config, propertyId, optionId, name, allRows);
      if (!renamed) return false;
      saveConfig(renamed.config);
      writeRows(propertyId, renamed.writes);
      return true;
    },
    recolor: (optionId, color) =>
      saveConfig(recolorStatusOption(config, propertyId, optionId, color)),
    move: (optionId, group, index) =>
      saveConfig(moveStatusOption(config, propertyId, optionId, group, index)),
    makeDefault: (optionId) => saveConfig(setDefaultStatus(config, propertyId, optionId)),
    remove: (optionId) => {
      const removed = readOnly ? null : removeStatusOption(config, propertyId, optionId, allRows);
      if (!removed) return;
      saveConfig(removed.config);
      writeRows(propertyId, removed.writes);
    },
  });

  const board = view.kind === "board" ? boardProperty(view, properties) : undefined;
  const dates = view.kind === "calendar" ? calendarProperty(view, properties) : undefined;
  const openRow = (id: string, full?: boolean) => {
    if (!full) {
      openPeek(id);
      return;
    }
    selectPage(id);
    closePeek();
  };
  const layoutProps: LayoutProps = {
    rows,
    properties,
    bare,
    peekId: peeked,
    onOpen: openRow,
    onAdd: addRow,
    readOnly,
  };

  const rowMenu = (event: ReactMouseEvent<HTMLElement>) => {
    const target = event.target as Element;
    if (readOnly || target.closest("input, textarea, [contenteditable='true']")) return;
    const rowId = target.closest<HTMLElement>("[data-page-id]")?.dataset.pageId;
    if (!rowId || !allRows.some((row) => row.id === rowId)) return;
    event.preventDefault();
    setRenaming(null);
    setMenu({ kind: "row", rowId, anchor: pointRect(event.clientX, event.clientY) });
  };
  const rename = (row: NotePage, name: InlineContent) => updatePage(row.id, titleFields(name));

  const moveRows = (ids: string[], targetId: string, place: RowPlace, unsort: boolean) => {
    if (readOnly || !document || !platform) return;
    const writes: WorkspaceMutation[] = reorderedRows(rows, ids, targetId, place).map(
      ({ id, row_order }) => ({ type: "set", path: ["pages", id, "row_order"], value: row_order }),
    );
    if (unsort) {
      const author = { id: platform.bootstrap.user.id, name: platform.bootstrap.user.displayName };
      writes.unshift(
        ...pagePatchWrites(
          document.state,
          databaseId,
          { database: withView(config, withSorts(view, [])) },
          author,
        ),
      );
    }
    if (writes.length) commitWrites(writes);
  };
  const dropRows = (ids: string[], targetId: string, place: RowPlace, anchor: AnchorRect) => {
    if (sorts.length) setMenu({ kind: "reorder", anchor, ids, targetId, place });
    else moveRows(ids, targetId, place, false);
  };
  const deleteRows = (ids: string[]) => {
    if (readOnly || !ids.length) return;
    if (peekPageId && ids.includes(peekPageId)) closePeek();
    commitWrites(ids.flatMap(trashWrites));
  };
  const cardEditing: CardEditing = {
    renamingId: renaming?.id ?? null,
    onStartRename: (id) => setRenaming({ id, caret: "all" }),
    onStopRename: () => setRenaming(null),
    onRename: rename,
    onAddInline: (values) => addRow(values, "card"),
  };
  const rowRenaming: RowRenaming = {
    renamingId: renaming?.id ?? null,
    renameCaret: renaming?.caret ?? "end",
    onStartRename: (id, caret = "all") => {
      if (!readOnly) setRenaming({ id, caret });
    },
    onStopRename: () => setRenaming(null),
    onRename: rename,
  };

  // Show horizontal view tabs whenever there are multiple views, or in page variant so users can add/switch views directly.
  const showTabs = config.views.length > 1 || (variant === "page" && !readOnly);
  const tabs = showTabs ? (
    <>
      <button
        type="button"
        className="db__view-switch"
        aria-haspopup="menu"
        aria-label={t("View: {name}", { name: shownViewName(view, t) })}
        onClick={(event) => setMenu({ kind: "views", anchor: rectOf(event.currentTarget) })}
      >
        <ViewIcon kind={view.kind} />
        <span className="view-tab__name">{shownViewName(view, t)}</span>
        <ChevronDown size={14} />
      </button>
      <div
        className="db__views"
        role="tablist"
        aria-label={t("Views")}
        ref={viewTabs.ref}
        onKeyDown={viewTabs.onKeyDown}
        onFocus={viewTabs.onFocus}
      >
        {config.views.map((item) => {
          const active = item.id === view.id;
          return (
            <button
              type="button"
              role="tab"
              key={item.id}
              id={`${panelId}-${item.id}`}
              aria-selected={active}
              aria-controls={active ? panelId : undefined}
              aria-haspopup={active ? "menu" : undefined}
              className={`view-tab ${active ? "is-active" : ""}`}
              onClick={(event) => {
                if (!active) openView(item.id);
                else if (!readOnly)
                  setMenu({ kind: "view", viewId: item.id, anchor: rectOf(event.currentTarget) });
              }}
              onContextMenu={(event) => {
                event.preventDefault();
                if (!readOnly)
                  setMenu({ kind: "view", viewId: item.id, anchor: rectOf(event.currentTarget) });
              }}
            >
              <ViewIcon kind={item.kind} />
              <span className="view-tab__name">{shownViewName(item, t)}</span>
            </button>
          );
        })}
        {readOnly ? null : (
          <Tooltip label={t("Add a view")}>
            <button
              type="button"
              className="view-tab view-tab--add"
              aria-label={t("Add a view")}
              onClick={(event) =>
                setMenu({ kind: "add-view", anchor: rectOf(event.currentTarget) })
              }
            >
              <Plus size={15} />
            </button>
          </Tooltip>
        )}
      </div>
    </>
  ) : null;

  const toolsHeld =
    (!minimized &&
      (activeFilterCount > 0 ||
        filterBarOpen ||
        sorts.length > 0 ||
        searchOpen ||
        Boolean(query))) ||
    menu !== null;

  let layout;
  if (view.kind === "board" && board) {
    layout = (
      <BoardLayout
        key={view.id}
        {...layoutProps}
        {...cardEditing}
        property={board}
        limit={loadLimit(view)}
        onMove={(row, value) => setProperty(row, board.id, value)}
      />
    );
  } else if (view.kind === "list") {
    layout = (
      <ListLayout
        key={view.id}
        {...layoutProps}
        {...rowRenaming}
        onAddInline={() => addRow({}, "cell")}
        titleLabel={titleLabel}
        limit={loadLimit(view)}
        onLoadLimit={(anchor) => setMenu({ kind: "load-limit", anchor })}
      />
    );
  } else if (view.kind === "gallery") {
    layout = (
      <GalleryLayout
        key={view.id}
        {...layoutProps}
        {...cardEditing}
        limit={loadLimit(view)}
        onLoadLimit={(anchor) => setMenu({ kind: "load-limit", anchor })}
        properties={cardProperties(view, properties)}
        preview={cardPreview(view, properties)}
      />
    );
  } else if (view.kind === "calendar" && dates) {
    layout = <CalendarLayout {...layoutProps} property={dates} />;
  } else {
    layout = (
      <TableLayout
        key={view.id}
        {...layoutProps}
        {...rowRenaming}
        onAddInline={() => addRow({}, "cell")}
        onSetProperty={setProperty}
        onAddOption={addOption}
        onRecolorOption={recolor}
        onAddProperty={(anchor) => setMenu({ kind: "property", anchor })}
        minimal={minimal}
        view={view}
        titleLabel={titleLabel}
        titleIcon={config.title_icon}
        menuColumn={menuColumn}
        onColumnMenu={(column, anchor) => setMenu({ kind: "column", column, anchor })}
        onResize={(column, width) => saveView(withColumnWidth(view, column, width))}
        onMoveColumn={(column, slot) => saveConfig(moveProperty(config, column, slot))}
        onLoadLimit={(anchor) => setMenu({ kind: "load-limit", anchor })}
        onMoveRows={dropRows}
        onDeleteRows={deleteRows}
        onRowMenu={(rowId, anchor) => {
          setRenaming(null);
          setMenu({ kind: "row", rowId, anchor });
        }}
      />
    );
  }

  return (
    <div
      ref={rootRef}
      className={`dbv dbv--${variant} ${readOnly ? "dbv--readonly" : ""} ${minimal ? "dbv--minimal" : ""} ${quiet ? "dbv--quiet" : ""}`}
      onContextMenu={rowMenu}
    >
      <div className={`db__toolbar ${toolsHeld ? "is-held" : ""}`}>
        {title ? <div className="db__title">{title}</div> : <div className="db__tabs">{tabs}</div>}
        <div className="db__tools">
          {readOnly ? null : (
            <Tooltip label={minimized ? t("Expand") : t("Minimize")}>
              <button
                type="button"
                className="db__tool db__fold"
                aria-label={minimized ? t("Expand") : t("Minimize")}
                onClick={foldTools}
              >
                {minimized ? <ChevronsLeft size={16} /> : <ChevronsRight size={16} />}
              </button>
            </Tooltip>
          )}
          {minimized ? null : (
            <>
              {!readOnly || activeFilterCount > 0 ? (
                <Tooltip
                  label={
                    activeFilterCount === 1
                      ? t("1 filter")
                      : activeFilterCount > 1
                        ? t("{count} filters", { count: activeFilterCount })
                        : t("Filter")
                  }
                >
                  <button
                    type="button"
                    className={`db__tool ${activeFilterCount > 0 || filterBarOpen ? "is-on" : ""}`}
                    aria-label={
                      activeFilterCount > 0
                        ? t("Filtered ({count})", { count: activeFilterCount })
                        : t("Filter")
                    }
                    aria-expanded={showFilterBar}
                    onClick={toggleFilterBar}
                  >
                    <Filter size={15} />
                    {activeFilterCount > 0 ? (
                      <span className="db__tool-label">{activeFilterCount}</span>
                    ) : null}
                  </button>
                </Tooltip>
              ) : null}
              {readOnly ? null : (
                <Tooltip label={sortTitle}>
                  <button
                    type="button"
                    className={`db__tool ${sorts.length ? "is-on" : ""}`}
                    aria-label={sortTitle}
                    onClick={(event) =>
                      setMenu({ kind: "sort", anchor: rectOf(event.currentTarget) })
                    }
                  >
                    {!sorts.length ? (
                      <ArrowDownAZ size={15} />
                    ) : sorts[0]!.direction === "desc" ? (
                      <ArrowDown size={15} />
                    ) : (
                      <ArrowUp size={15} />
                    )}
                    {sorts.length ? <span className="db__tool-label">{sortLabel}</span> : null}
                  </button>
                </Tooltip>
              )}
              <input
                ref={searchRef}
                className={`db__search ${searchOpen ? "is-open" : ""}`}
                value={query}
                aria-label={t("Search this database")}
                placeholder={t("Search…")}
                tabIndex={searchOpen ? 0 : -1}
                onChange={(event) => setQuery(event.target.value)}
                onBlur={() => {
                  if (!query) setSearchOpen(false);
                }}
                onKeyDown={(event) => {
                  if (event.key !== "Escape" || imeComposing(event)) return;
                  setQuery("");
                  setSearchOpen(false);
                }}
              />
              <Tooltip label={t("Search")}>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={t("Search this database")}
                  onClick={() => {
                    setSearchOpen((open) => !open);
                    window.setTimeout(() => searchRef.current?.focus(), 60);
                  }}
                >
                  <Search size={16} />
                </button>
              </Tooltip>
            </>
          )}
          {readOnly ? (
            variant === "inline" ? (
              <Tooltip label={t("Open as full page")}>
                <button
                  type="button"
                  className="db__tool"
                  aria-label={t("Open as full page")}
                  onClick={() => selectPage(databaseId)}
                >
                  <ArrowUpRight size={16} />
                </button>
              </Tooltip>
            ) : null
          ) : (
            <Tooltip label={t("View and database settings")}>
              <button
                type="button"
                className={`db__tool ${menu?.kind === "view" && menu.viewId === view.id ? "is-open" : ""}`}
                aria-label={t("View and database settings")}
                aria-haspopup="menu"
                onClick={(event) =>
                  setMenu({ kind: "view", viewId: view.id, anchor: rectOf(event.currentTarget) })
                }
              >
                <MoreHorizontal size={16} />
              </button>
            </Tooltip>
          )}
        </div>
      </div>

      {title && tabs ? (
        <div className="db__toolbar db__toolbar--tabs">
          <div className="db__tabs">{tabs}</div>
        </div>
      ) : null}

      {showFilterBar ? (
        <DatabaseFilterBar
          filters={activeFilters}
          properties={properties}
          titleLabel={titleLabel}
          readOnly={readOnly}
          onChange={saveFilters}
          onCollapse={() => setFilterBarOpen(false)}
        />
      ) : null}

      <div
        className="db__panel"
        role={tabs ? "tabpanel" : undefined}
        id={panelId}
        aria-labelledby={tabs ? `${panelId}-${view.id}` : undefined}
      >
        {layout}
      </div>

      {columnMenu && menuColumn && (menuColumn === TITLE_COLUMN || menuProperty) ? (
        <PropertyMenu
          key={menuColumn}
          anchor={columnMenu.anchor}
          databaseId={databaseId}
          property={menuProperty ?? null}
          name={shownName(
            menuProperty ? menuProperty.name : (config.title_name ?? titleName(config)),
            t,
          )}
          placeholder={menuProperty ? t(PROPERTY_LABELS[menuProperty.type]) : t("Name")}
          icon={menuProperty ? menuProperty.icon : config.title_icon}
          sort={sorts.find((sort) => sort.property_id === menuColumn)?.direction}
          wrap={
            menuColumn === TITLE_COLUMN || menuProperty?.type === "text"
              ? columnWraps(view, menuColumn)
              : undefined
          }
          statusEditing={
            menuProperty?.type === "status" ? statusEditing(menuProperty.id) : undefined
          }
          onRename={(name) => saveConfig(renameProperty(config, menuColumn, name))}
          onIcon={(icon) => saveConfig(setPropertyIcon(config, menuColumn, icon))}
          onChangeType={(type) => saveConfig(changePropertyType(config, menuColumn, type, allRows))}
          onSort={(direction) => saveView(sortByColumn(view, properties, menuColumn, direction))}
          onWrap={(wraps) => saveView(withColumnWrap(view, menuColumn, wraps))}
          onInsert={(side) => insertColumn(menuColumn, side)}
          onDuplicate={() => duplicateColumn(menuColumn)}
          onDelete={() => saveConfig(removeProperty(config, menuColumn))}
          onClose={() => setMenu(null)}
        />
      ) : null}

      <DatabaseMenus
        menu={menu}
        setMenu={setMenu}
        databaseId={databaseId}
        variant={variant}
        config={config}
        view={view}
        properties={properties}
        allRows={allRows}
        sorts={sorts}
        sortColumns={sortColumns}
        document={document}
        authorDisplayName={platform?.bootstrap.user.displayName}
        peekPageId={peekPageId}
        closePeek={closePeek}
        selectPage={selectPage}
        archivePage={archivePage}
        commitWrites={commitWrites}
        toast={toast}
        saveConfig={saveConfig}
        saveView={saveView}
        openView={openView}
        addView={addView}
        changeLayout={changeLayout}
        addColumn={addColumn}
        saveSorts={saveSorts}
        openRow={openRow}
        moveRows={moveRows}
      />
    </div>
  );
}

function minimizedCheck(view: View): boolean {
  return Boolean(view.tools_minimized);
}
