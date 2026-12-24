import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/SearchSelect";
import { FormGrid, FormRow } from "@/components/FormGrid";
import { SegmentedTabs } from "@/components/SegmentedTabs";
import type {
  CatalogDataset, CatalogField, FilterOp, RangeKey, ReportDefinition, ReportFilter,
} from "@/types/reporting";

const RANGE_LABELS: Record<RangeKey, string> = {
  today: "Today",
  yesterday: "Yesterday",
  last_7_days: "Last 7 days",
  last_30_days: "Last 30 days",
  last_90_days: "Last 90 days",
  last_365_days: "Last 365 days",
  this_month: "This month",
  last_month: "Last month",
  this_quarter: "This quarter",
  this_year: "This year",
  last_year: "Last year",
  all_time: "All time",
  custom: "Custom dates",
};

const FILTER_LABELS: Record<FilterOp, string> = {
  eq: "is",
  ne: "is not",
  gt: "greater than",
  gte: "at least",
  lt: "less than",
  lte: "at most",
  contains: "contains",
  starts: "starts with",
  ends: "ends with",
  in: "is one of",
  not_in: "is not one of",
  between: "between",
  is_null: "is empty",
  not_null: "is not empty",
};

const TEXT_OPS: FilterOp[] = ["eq", "ne", "contains", "starts", "ends", "in", "not_in", "is_null", "not_null"];
const VALUE_OPS: FilterOp[] = ["eq", "ne", "gt", "gte", "lt", "lte", "between", "is_null", "not_null"];
const ENUM_OPS: FilterOp[] = ["eq", "ne", "in", "not_in", "is_null", "not_null"];

export function definitionForDataset(dataset: CatalogDataset): ReportDefinition {
  return {
    dataset: dataset.key,
    columns: [...dataset.default_columns],
    group_by: [],
    measures: dataset.measures.some((measure) => measure.key === "count") ? ["count"] : dataset.measures.slice(0, 1).map((m) => m.key),
    filters: [],
    date_field: dataset.default_date,
    range: "this_month",
    sort: dataset.default_columns[0],
    dir: "asc",
    page: 1,
    per_page: 50,
  };
}

export function normaliseDefinition(definition: ReportDefinition): ReportDefinition {
  return {
    ...definition,
    page: definition.page ?? 1,
    filters: (definition.filters ?? []).map((filter) => {
      if ((filter.op === "in" || filter.op === "not_in") && typeof filter.value === "string") {
        return {
          ...filter,
          value: filter.value.split(",").map((value) => value.trim()).filter(Boolean),
        };
      }
      return filter;
    }),
  };
}

export function ReportDefinitionBuilder({
  datasets,
  ranges,
  pageSizes,
  definition,
  onChange,
}: {
  datasets: CatalogDataset[];
  ranges: RangeKey[];
  pageSizes: number[];
  definition: ReportDefinition;
  onChange: (definition: ReportDefinition) => void;
}) {
  const dataset = datasets.find((item) => item.key === definition.dataset) ?? datasets[0];
  if (!dataset) return null;

  const summary = (definition.group_by?.length ?? 0) > 0;
  const fieldsByKey = new Map(dataset.fields.map((field) => [field.key, field]));
  const outputKeys = summary
    ? [...(definition.group_by ?? []), ...(definition.measures ?? [])]
    : definition.columns ?? [];

  const set = <K extends keyof ReportDefinition>(key: K, value: ReportDefinition[K]) => {
    onChange({ ...definition, [key]: value, page: 1 });
  };

  const changeDataset = (key: string) => {
    const next = datasets.find((item) => item.key === key);
    if (next) onChange(definitionForDataset(next));
  };

  const setMode = (mode: "detail" | "summary") => {
    if (mode === "detail") {
      onChange({ ...definition, group_by: [], sort: definition.columns?.[0] ?? dataset.default_columns[0], page: 1 });
      return;
    }
    const group = dataset.fields.find((field) => field.groupable)?.key;
    const measure = dataset.measures.find((item) => item.key === "count")?.key ?? dataset.measures[0]?.key;
    onChange({
      ...definition,
      group_by: group ? [group] : [],
      measures: definition.measures?.length ? definition.measures : measure ? [measure] : [],
      sort: measure ?? group,
      dir: "desc",
      page: 1,
    });
  };

  const toggleKey = (key: "columns" | "group_by" | "measures", value: string) => {
    const current = definition[key] ?? [];
    const next = current.includes(value) ? current.filter((item) => item !== value) : [...current, value];
    set(key, next);
  };

  const addFilter = () => {
    const field = dataset.fields.find((item) => item.filterable);
    if (!field) return;
    set("filters", [...(definition.filters ?? []), { field: field.key, op: "eq", value: "" }]);
  };

  const updateFilter = (index: number, patch: Partial<ReportFilter>) => {
    set("filters", (definition.filters ?? []).map((filter, i) => i === index ? { ...filter, ...patch } : filter));
  };

  const removeFilter = (index: number) => {
    set("filters", (definition.filters ?? []).filter((_, i) => i !== index));
  };

  return (
    <FormGrid>
      <FormRow label="Report subject" required hint={dataset.blurb}>
        <Select value={dataset.key} onValueChange={changeDataset}>
          <SelectTrigger className="w-full sm:w-72"><SelectValue /></SelectTrigger>
          <SelectContent>
            {datasets.map((item) => <SelectItem key={item.key} value={item.key}>{item.label}</SelectItem>)}
          </SelectContent>
        </Select>
      </FormRow>

      <FormRow label="Report layout">
        <SegmentedTabs
          tabs={[
            { value: "detail" as const, label: "Detailed rows" },
            { value: "summary" as const, label: "Summarise & compare" },
          ]}
          value={summary ? "summary" : "detail"}
          onChange={setMode}
          size="sm"
        />
      </FormRow>

      {!summary && (
        <FormRow label="Columns" required hint={`${definition.columns?.length ?? 0} selected · choose the fields people need to act on.`}>
          <CheckList
            items={dataset.fields}
            selected={definition.columns ?? []}
            onToggle={(key) => toggleKey("columns", key)}
          />
        </FormRow>
      )}

      {summary && (
        <>
          <FormRow label="Group by" required hint="For example, Area + SLA state answers where breaches are concentrated.">
            <CheckList
              items={dataset.fields.filter((field) => field.groupable)}
              selected={definition.group_by ?? []}
              onToggle={(key) => toggleKey("group_by", key)}
            />
          </FormRow>
          <FormRow label="Measures" required hint="The figures calculated for every group.">
            <CheckList
              items={dataset.measures}
              selected={definition.measures ?? []}
              onToggle={(key) => toggleKey("measures", key)}
            />
          </FormRow>
        </>
      )}

      <FormRow label="Filters" hint="Add only the conditions you need. Empty filter rows are ignored.">
        <div className="space-y-3">
          {(definition.filters ?? []).map((filter, index) => {
            const field = fieldsByKey.get(filter.field) ?? dataset.fields[0];
            const operators = operatorsFor(field);
            return (
              <div key={`${index}-${filter.field}`} className="rounded-lg border bg-muted/20 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Select
                    value={filter.field}
                    onValueChange={(value) => updateFilter(index, { field: value, op: "eq", value: "" })}
                  >
                    <SelectTrigger className="min-w-44 flex-1"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {dataset.fields.filter((item) => item.filterable).map((item) => (
                        <SelectItem key={item.key} value={item.key}>{item.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Select value={filter.op} onValueChange={(value) => updateFilter(index, { op: value as FilterOp, value: value === "between" ? ["", ""] : "" })}>
                    <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {operators.map((operator) => (
                        <SelectItem key={operator} value={operator}>{FILTER_LABELS[operator]}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FilterValue field={field} filter={filter} onChange={(value) => updateFilter(index, { value })} />
                  <Button type="button" variant="ghost" size="icon" aria-label="Remove filter" onClick={() => removeFilter(index)}>
                    <Trash2 className="h-4 w-4 text-destructive" />
                  </Button>
                </div>
              </div>
            );
          })}
          <Button type="button" variant="outline" size="sm" onClick={addFilter}>
            <Plus className="h-4 w-4" /> Add filter
          </Button>
        </div>
      </FormRow>

      <FormRow label="Date window" hint="The server resolves named windows in MP TV's timezone.">
        <div className="flex flex-wrap gap-2">
          <Select value={definition.date_field ?? dataset.default_date} onValueChange={(value) => set("date_field", value)}>
            <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
            <SelectContent>
              {dataset.date_fields.map((field) => <SelectItem key={field.key} value={field.key}>{field.label}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={definition.range ?? "this_month"} onValueChange={(value) => set("range", value as RangeKey)}>
            <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
            <SelectContent>
              {ranges.map((range) => <SelectItem key={range} value={range}>{RANGE_LABELS[range]}</SelectItem>)}
            </SelectContent>
          </Select>
          {definition.range === "custom" && (
            <>
              <Input aria-label="From date" type="date" className="w-40" value={definition.from ?? ""} onChange={(event) => set("from", event.target.value)} />
              <Input aria-label="To date" type="date" className="w-40" value={definition.to ?? ""} onChange={(event) => set("to", event.target.value)} />
            </>
          )}
        </div>
      </FormRow>

      <FormRow label="Sort & page size">
        <div className="flex flex-wrap gap-2">
          <Select value={definition.sort ?? outputKeys[0] ?? ""} onValueChange={(value) => set("sort", value)}>
            <SelectTrigger className="w-52"><SelectValue placeholder="Sort column" /></SelectTrigger>
            <SelectContent>
              {(summary
                ? [
                    ...dataset.fields.filter((field) => definition.group_by?.includes(field.key)),
                    ...dataset.measures.filter((measure) => definition.measures?.includes(measure.key)),
                  ]
                : dataset.fields.filter((field) => definition.columns?.includes(field.key))
              ).map((item) => <SelectItem key={item.key} value={item.key}>{item.label}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={definition.dir ?? "asc"} onValueChange={(value) => set("dir", value as "asc" | "desc")}>
            <SelectTrigger className="w-36"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="asc">Ascending</SelectItem>
              <SelectItem value="desc">Descending</SelectItem>
            </SelectContent>
          </Select>
          <Select value={String(definition.per_page ?? 50)} onValueChange={(value) => set("per_page", Number(value))}>
            <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
            <SelectContent>
              {pageSizes.map((size) => <SelectItem key={size} value={String(size)}>{size} rows</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </FormRow>
    </FormGrid>
  );
}

function CheckList({ items, selected, onToggle }: {
  items: Array<{ key: string; label: string }>;
  selected: string[];
  onToggle: (key: string) => void;
}) {
  return (
    <div className="max-h-64 overflow-y-auto rounded-lg border p-3 columns-1 sm:columns-2 lg:columns-3">
      {items.map((item) => (
        <label key={item.key} className="mb-2 flex break-inside-avoid cursor-pointer items-center gap-2 text-sm text-card-foreground">
          <Checkbox checked={selected.includes(item.key)} onCheckedChange={() => onToggle(item.key)} />
          <span>{item.label}</span>
        </label>
      ))}
    </div>
  );
}

function operatorsFor(field?: CatalogField): FilterOp[] {
  if (!field) return TEXT_OPS;
  if (field.type === "enum" || field.type === "bool") return ENUM_OPS;
  if (["number", "money", "percent", "date", "datetime"].includes(field.type)) return VALUE_OPS;
  return TEXT_OPS;
}

function FilterValue({ field, filter, onChange }: {
  field?: CatalogField;
  filter: ReportFilter;
  onChange: (value: ReportFilter["value"]) => void;
}) {
  if (filter.op === "is_null" || filter.op === "not_null") {
    return <span className="flex-1 text-xs text-muted-foreground">No value needed</span>;
  }

  if (filter.op === "between") {
    const pair = Array.isArray(filter.value) ? filter.value : ["", ""];
    const type = field && ["date", "datetime"].includes(field.type) ? "date" : field && ["number", "money", "percent"].includes(field.type) ? "number" : "text";
    return (
      <div className="flex min-w-64 flex-1 items-center gap-2">
        <Input type={type} value={String(pair[0] ?? "")} onChange={(event) => onChange([event.target.value, pair[1] ?? ""])} />
        <span className="text-xs text-muted-foreground">and</span>
        <Input type={type} value={String(pair[1] ?? "")} onChange={(event) => onChange([pair[0] ?? "", event.target.value])} />
      </div>
    );
  }

  if (field?.type === "enum" && field.options?.length && filter.op !== "in" && filter.op !== "not_in") {
    return (
      <Select value={String(filter.value ?? "")} onValueChange={onChange}>
        <SelectTrigger className="min-w-44 flex-1"><SelectValue placeholder="Choose value" /></SelectTrigger>
        <SelectContent>
          {field.options.map((option) => <SelectItem key={option} value={option}>{option.replace(/_/g, " ")}</SelectItem>)}
        </SelectContent>
      </Select>
    );
  }

  if (field?.type === "bool" && filter.op !== "in" && filter.op !== "not_in") {
    return (
      <Select value={filter.value === true || filter.value === 1 || filter.value === "1" ? "1" : filter.value === false || filter.value === 0 || filter.value === "0" ? "0" : ""} onValueChange={(value) => onChange(value === "1")}>
        <SelectTrigger className="min-w-36 flex-1"><SelectValue placeholder="Yes or no" /></SelectTrigger>
        <SelectContent><SelectItem value="1">Yes</SelectItem><SelectItem value="0">No</SelectItem></SelectContent>
      </Select>
    );
  }

  const inputType = field && ["number", "money", "percent"].includes(field.type)
    ? "number"
    : field && ["date", "datetime"].includes(field.type)
      ? "date"
      : "text";
  const value = Array.isArray(filter.value) ? filter.value.join(", ") : String(filter.value ?? "");
  return (
    <Input
      className="min-w-52 flex-1"
      type={inputType}
      value={value}
      placeholder={filter.op === "in" || filter.op === "not_in" ? "Comma-separated values" : "Value"}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}
