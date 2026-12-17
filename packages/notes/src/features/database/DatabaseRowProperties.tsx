import { Plus } from "lucide-react";
import { useState } from "react";
import { MenuItem, MenuList } from "../../components/Menu.tsx";
import { Popover } from "../../components/Popover.tsx";
import { useWorkspace } from "../../app/workspace-context.tsx";
import { usePage } from "../../app/workspace-store.ts";
import { createId } from "../../core/ids.ts";
import type { OptionColor, PropertyType, PropertyValue } from "../../core/types.ts";
import { rectOf, type AnchorRect } from "../../hooks/useAnchoredPosition.ts";
import { useNotesT } from "../../i18n/NotesLocale.tsx";
import { shownPropertyName } from "./database-labels.ts";
import {
  insertProperty,
  PROPERTY_LABELS,
  PROPERTY_TYPES,
  recolorOption,
  rowValues,
  withOption,
} from "./database-model.ts";
import { PropertyEditor, PropertyIcon, TypeIcon } from "./properties.tsx";

export function DatabaseRowProperties({
  pageId,
  readOnly: forcedReadOnly = false,
}: {
  pageId: string;
  readOnly?: boolean | undefined;
}) {
  const { updatePage, canEdit } = useWorkspace();
  const t = useNotesT();
  const row = usePage(pageId);
  const database = usePage(row?.parent_id ?? "");
  const [addAnchor, setAddAnchor] = useState<AnchorRect | null>(null);

  const config = database?.kind === "database" ? database.database : undefined;
  if (!row || !database || !config) return null;

  const rowReadOnly = forcedReadOnly || !canEdit(row.id);
  const dbReadOnly = forcedReadOnly || !canEdit(database.id);

  const setProperty = (propertyId: string, value: PropertyValue) => {
    if (rowReadOnly) return;
    updatePage(row.id, rowValues(row, { [propertyId]: value }));
  };

  const addOption = (propertyId: string, name: string) => {
    if (dbReadOnly) return;
    updatePage(database.id, { database: withOption(config, propertyId, name) });
  };

  const recolor = (propertyId: string, name: string, color: OptionColor) => {
    if (dbReadOnly) return;
    updatePage(database.id, { database: recolorOption(config, propertyId, name, color) });
  };

  const addProperty = (type: PropertyType) => {
    if (dbReadOnly) return;
    const made = insertProperty(config, createId("property"), type, config.properties.length);
    updatePage(database.id, { database: made.config });
    setAddAnchor(null);
  };

  if (config.properties.length === 0 && dbReadOnly) return null;

  return (
    <section
      className="page-props"
      aria-label={t("Page properties")}
      data-testid="database-row-properties"
    >
      {config.properties.map((property) => (
        <div key={property.id} className="page-props__row" data-property-id={property.id}>
          <div className="page-props__label">
            <PropertyIcon property={property} size={14} />
            <span className="page-props__name">{shownPropertyName(property, t)}</span>
          </div>
          <div className="page-props__value">
            <PropertyEditor
              property={property}
              value={row.properties?.[property.id]}
              row={row}
              readOnly={rowReadOnly}
              wrap
              onChange={(next) => setProperty(property.id, next)}
              onCreateOption={(name) => addOption(property.id, name)}
              onRecolorOption={(name, color) => recolor(property.id, name, color)}
            />
          </div>
        </div>
      ))}
      {dbReadOnly ? null : (
        <button
          type="button"
          className="page-props__add"
          onClick={(event) => setAddAnchor(rectOf(event.currentTarget))}
        >
          <Plus size={14} />
          <span>{t("Add a property")}</span>
        </button>
      )}
      <Popover
        open={Boolean(addAnchor)}
        anchor={addAnchor}
        placement="bottom-start"
        label={t("Add property")}
        onDismiss={() => setAddAnchor(null)}
      >
        <MenuList label={t("Property type")} autoFocus>
          {PROPERTY_TYPES.map((type) => (
            <MenuItem
              key={type}
              icon={<TypeIcon type={type} />}
              label={t(PROPERTY_LABELS[type])}
              onSelect={() => addProperty(type)}
            />
          ))}
        </MenuList>
      </Popover>
    </section>
  );
}
