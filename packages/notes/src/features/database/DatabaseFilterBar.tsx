import { Plus, X } from "lucide-react";
import { useMemo } from "react";
import { useWorkspaceState } from "../../app/workspace-store.ts";
import { pageName } from "../../core/block-tree.ts";
import { createId } from "../../core/ids.ts";
import type {
  DatabaseProperty,
  FilterOperator,
  ViewFilterCombinator,
  ViewFilterGroup,
  ViewFilterRule,
} from "../../core/types.ts";
import { useNotesT } from "../../i18n/NotesLocale.tsx";
import { shownPropertyName, shownStatusName } from "./database-labels.ts";
import {
  defaultOperatorFor,
  FILTER_OPERATOR_LABELS,
  filterable,
  filterOperatorsFor,
  operatorNeedsValue,
  propertyOptions,
  TITLE_COLUMN,
} from "./database-model.ts";

export function DatabaseFilterBar({
  filters,
  properties,
  titleLabel,
  readOnly,
  onChange,
  onCollapse,
}: {
  filters: ViewFilterGroup;
  properties: readonly DatabaseProperty[];
  titleLabel: string;
  readOnly: boolean;
  onChange(next: ViewFilterGroup): void;
  onCollapse(): void;
}) {
  const t = useNotesT();
  const untitled = t("Untitled");
  const pages = useWorkspaceState((state) => state.pages);
  const filterTargets = useMemo(
    () => [
      { id: TITLE_COLUMN, label: titleLabel, type: "title" as const, property: null },
      ...properties.filter(filterable).map((property) => ({
        id: property.id,
        label: shownPropertyName(property, t),
        type: property.type,
        property,
      })),
    ],
    [properties, titleLabel, t],
  );
  const relationCandidates = useMemo(
    () =>
      Object.values(pages)
        .filter((page) => !page.archived)
        .toSorted((a, b) => (pageName(a) || untitled).localeCompare(pageName(b) || untitled)),
    [pages, untitled],
  );

  const defaultValueFor = (targetId: string): string => {
    const target = filterTargets.find((item) => item.id === targetId);
    if (!target?.property) return "";
    if (target.property.type === "checkbox") return "true";
    if (
      target.property.type === "status" ||
      target.property.type === "select" ||
      target.property.type === "multi_select"
    ) {
      return propertyOptions(target.property)[0] ?? "";
    }
    return "";
  };

  const addRule = () => {
    const first = filterTargets[1] ?? filterTargets[0];
    if (!first) return;
    const nextRule: ViewFilterRule = {
      id: createId("filter"),
      property_id: first.id,
      operator: defaultOperatorFor(first.type),
      value: defaultValueFor(first.id),
    };
    onChange({ combinator: filters.combinator, rules: [...filters.rules, nextRule] });
  };

  const updateRule = (ruleId: string, patch: Partial<ViewFilterRule>) => {
    onChange({
      combinator: filters.combinator,
      rules: filters.rules.map((rule) => (rule.id === ruleId ? { ...rule, ...patch } : rule)),
    });
  };

  const removeRule = (ruleId: string) => {
    const nextRules = filters.rules.filter((rule) => rule.id !== ruleId);
    onChange({ combinator: filters.combinator, rules: nextRules });
    if (nextRules.length === 0) onCollapse();
  };

  const setCombinator = (combinator: ViewFilterCombinator) => {
    onChange({ combinator, rules: filters.rules });
  };

  return (
    <div className="db-filterbar" role="region" aria-label={t("Database filters")}>
      <div className="db-filterbar__rules">
        {filters.rules.map((rule, index) => {
          const target =
            filterTargets.find((item) => item.id === rule.property_id) ?? filterTargets[0];
          if (!target) return null;
          const operators = filterOperatorsFor(target.type);
          const operator = operators.includes(rule.operator) ? rule.operator : operators[0]!;
          const needsValue = operatorNeedsValue(operator);
          const property = target.property;

          return (
            <div key={rule.id} className="db-filterbar__row" data-filter-rule={rule.id}>
              {index === 0 ? (
                <span className="db-filterbar__join db-filterbar__join--where">{t("Where")}</span>
              ) : index === 1 ? (
                <select
                  className="db-filterbar__select db-filterbar__combinator"
                  aria-label={t("Filter logic")}
                  disabled={readOnly}
                  value={filters.combinator}
                  onChange={(event) => setCombinator(event.target.value === "or" ? "or" : "and")}
                >
                  <option value="and">{t("AND")}</option>
                  <option value="or">{t("OR")}</option>
                </select>
              ) : (
                <span className="db-filterbar__join">{t(filters.combinator.toUpperCase())}</span>
              )}

              <select
                className="db-filterbar__select"
                aria-label={t("Filter {index} property", { index: index + 1 })}
                disabled={readOnly}
                value={target.id}
                onChange={(event) => {
                  const nextId = event.target.value;
                  const nextTarget = filterTargets.find((item) => item.id === nextId);
                  if (!nextTarget) return;
                  updateRule(rule.id, {
                    property_id: nextId,
                    operator: defaultOperatorFor(nextTarget.type),
                    value: defaultValueFor(nextId),
                  });
                }}
              >
                {filterTargets.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>

              <select
                className="db-filterbar__select"
                aria-label={t("Filter {index} operator", { index: index + 1 })}
                disabled={readOnly}
                value={operator}
                onChange={(event) =>
                  updateRule(rule.id, { operator: event.target.value as FilterOperator })
                }
              >
                {operators.map((op) => (
                  <option key={op} value={op}>
                    {t(FILTER_OPERATOR_LABELS[op])}
                  </option>
                ))}
              </select>

              {needsValue ? (
                property?.type === "checkbox" ? (
                  <select
                    className="db-filterbar__select"
                    aria-label={t("Filter {index} value", { index: index + 1 })}
                    disabled={readOnly}
                    value={rule.value === "false" ? "false" : "true"}
                    onChange={(event) => updateRule(rule.id, { value: event.target.value })}
                  >
                    <option value="true">{t("Checked")}</option>
                    <option value="false">{t("Unchecked")}</option>
                  </select>
                ) : property &&
                  (property.type === "status" ||
                    property.type === "select" ||
                    property.type === "multi_select") ? (
                  <select
                    className="db-filterbar__select"
                    aria-label={t("Filter {index} value", { index: index + 1 })}
                    disabled={readOnly}
                    value={rule.value ?? ""}
                    onChange={(event) => updateRule(rule.id, { value: event.target.value })}
                  >
                    <option value="">{t("Any")}</option>
                    {propertyOptions(property).map((option) => (
                      <option key={option} value={option}>
                        {property.type === "status" ? shownStatusName(option, t) : option}
                      </option>
                    ))}
                  </select>
                ) : property?.type === "relation" ? (
                  <select
                    className="db-filterbar__select"
                    aria-label={t("Filter {index} value", { index: index + 1 })}
                    disabled={readOnly}
                    value={rule.value ?? ""}
                    onChange={(event) => updateRule(rule.id, { value: event.target.value })}
                  >
                    <option value="">{t("Any page")}</option>
                    {relationCandidates.map((page) => (
                      <option key={page.id} value={page.id}>
                        {pageName(page) || untitled}
                      </option>
                    ))}
                  </select>
                ) : property?.type === "date" ? (
                  <input
                    type="date"
                    className="db-filterbar__input"
                    aria-label={t("Filter {index} value", { index: index + 1 })}
                    disabled={readOnly}
                    value={rule.value ?? ""}
                    onChange={(event) => updateRule(rule.id, { value: event.target.value })}
                  />
                ) : property?.type === "number" ? (
                  <input
                    type="text"
                    inputMode="decimal"
                    className="db-filterbar__input db-filterbar__input--number"
                    aria-label={t("Filter {index} value", { index: index + 1 })}
                    placeholder={t("Number…")}
                    disabled={readOnly}
                    value={rule.value ?? ""}
                    onChange={(event) => updateRule(rule.id, { value: event.target.value })}
                  />
                ) : (
                  <input
                    type="text"
                    className="db-filterbar__input"
                    aria-label={t("Filter {index} value", { index: index + 1 })}
                    placeholder={t("Value…")}
                    disabled={readOnly}
                    value={rule.value ?? ""}
                    onChange={(event) => updateRule(rule.id, { value: event.target.value })}
                  />
                )
              ) : null}

              {readOnly ? null : (
                <button
                  type="button"
                  className="icon-btn icon-btn--sm"
                  aria-label={t("Remove filter")}
                  onClick={() => removeRule(rule.id)}
                >
                  <X size={13} />
                </button>
              )}
            </div>
          );
        })}
      </div>

      <div className="db-filterbar__actions">
        {readOnly ? null : (
          <button type="button" className="db-filterbar__btn" onClick={addRule}>
            <Plus size={13} />
            {t("Add filter")}
          </button>
        )}
        {!readOnly && filters.rules.length > 0 ? (
          <button
            type="button"
            className="db-filterbar__btn"
            onClick={() => {
              onChange({ combinator: "and", rules: [] });
              onCollapse();
            }}
          >
            {t("Clear")}
          </button>
        ) : null}
        {filters.rules.length === 0 ? (
          <button
            type="button"
            className="icon-btn icon-btn--sm"
            aria-label={t("Close filter bar")}
            onClick={onCollapse}
          >
            <X size={13} />
          </button>
        ) : null}
      </div>
    </div>
  );
}
