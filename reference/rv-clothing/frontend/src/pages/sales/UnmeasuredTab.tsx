import { Link } from "react-router-dom";
import { GraduationCap, Layers, Ruler, Shirt, Users } from "lucide-react";
import { FigureRow } from "@/components/erp/Screen";
import { FilterSelect } from "@/components/FilterSelect";
import { ListExport } from "@/components/raymond/ListExport";
import { ListShell, type Column } from "@/components/raymond/ListShell";
import { Field } from "@/components/raymond/Field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { useReference } from "@/contexts/ReferenceDataContext";
import { useServerList } from "@/hooks/useServerList";
import { listFetcher } from "@/lib/api/admin";
import type { ExportSpec } from "@/lib/exportColumns";

export interface UnmeasuredRow {
  id: string;
  customer_id: number;
  student_code: string | null;
  person_name: string;
  class_name: string;
  section: string;
  gender: string | null;
  phone: string | null;
  item_id: number | null;
  item_name: string;
  season: string;
}

export interface UnmeasuredSummary {
  total: number;
  students_count: number;
  classes: string[];
  sections: string[];
  garments: { item_id: number; item_name: string }[];
  season: string;
}

const UNMEASURED_EXPORT: ExportSpec = {
  key: "measurements-unmeasured",
  title: "Not measured yet",
  columns: [
    { key: "person_name", label: "Student", value: (r) => (r as UnmeasuredRow).person_name },
    { key: "student_code", label: "Student ID", value: (r) => (r as UnmeasuredRow).student_code ?? "" },
    { key: "class_name", label: "Class", value: (r) => (r as UnmeasuredRow).class_name },
    { key: "section", label: "Section", value: (r) => (r as UnmeasuredRow).section },
    { key: "gender", label: "Boy / girl", value: (r) => ((r as UnmeasuredRow).gender === "male" ? "Boy" : (r as UnmeasuredRow).gender === "female" ? "Girl" : "") },
    { key: "item_name", label: "Garment", value: (r) => (r as UnmeasuredRow).item_name },
    { key: "season", label: "Season", value: (r) => (r as UnmeasuredRow).season },
    { key: "phone", label: "Mobile", value: (r) => (r as UnmeasuredRow).phone ?? "" },
  ],
};

/** Students of the chosen school and season without a measurement yet, with class, section, garment and export. */
export function UnmeasuredTab({
  schoolId,
  season,
  onSchoolChange,
  onSeasonChange,
}: {
  schoolId: string;
  season: string;
  onSchoolChange: (v: string) => void;
  onSeasonChange: (v: string) => void;
}) {
  const { can } = useAuth();
  const { schools } = useReference();
  const list = useServerList<UnmeasuredRow, UnmeasuredSummary>(
    listFetcher("/measurements/unmeasured", { school_id: schoolId || undefined, season: season || undefined }),
    { defaultSort: "name", filterKeys: ["class", "section", "item_id", "gender"], scope: false },
  );
  const summary = list.summary;

  const columns: Column<UnmeasuredRow>[] = [
    {
      key: "name",
      label: "Student",
      render: (r) => (
        <div data-list-cell="">
          <p><strong>{r.person_name}</strong><small>{[r.student_code, r.phone].filter(Boolean).join(" · ")}</small></p>
        </div>
      ),
    },
    { key: "class", label: "Class", render: (r) => r.class_name || "—" },
    { key: "section", label: "Section", render: (r) => r.section || "—" },
    { key: "garment", label: "Garment", render: (r) => r.item_name },
    {
      key: "action",
      label: "",
      align: "right",
      render: (r) => can("measurements.manage") ? (
        <Button size="sm" variant="outline" asChild>
          <Link to={`/sales/measurements/new?customer=${r.customer_id}${r.item_id ? `&item_id=${r.item_id}` : ""}`}>
            <Ruler className="h-4 w-4" /> Measure
          </Link>
        </Button>
      ) : null,
    },
  ];

  return (
    <div className="space-y-3 pt-2">
      {schoolId && summary && (
        <FigureRow items={[
          { label: "Students not measured", value: summary.students_count, tone: summary.students_count > 0 ? "warn" : "good" },
          { label: "Garments to measure", value: summary.total },
          { label: "Season", value: summary.season || season || "All" },
        ]} />
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {can("customers.export") && <ListExport spec={UNMEASURED_EXPORT} list={list} />}
      </div>
      {!schoolId ? (
        <div className="space-y-3 rounded-lg border bg-card p-6 text-center">
          <div className="mx-auto max-w-xs">
            <FilterSelect icon={GraduationCap} value={schoolId} onChange={(v) => onSchoolChange(v === "all" ? "" : v)} allLabel="Choose a school" options={schools.map((s) => ({ value: String(s.id), label: s.name }))} />
          </div>
          <p className="text-sm text-muted-foreground">Choose a school to list students without a measurement for the season.</p>
        </div>
      ) : (
        <ListShell
          list={list}
          columns={columns}
          searchPlaceholder="Student name, ID or mobile…"
          itemLabel="missing measurements"
          mainFilter={
            <FilterSelect
              icon={GraduationCap}
              value={schoolId}
              onChange={(v) => onSchoolChange(v === "all" ? "" : v)}
              allLabel="All schools"
              options={schools.map((s) => ({ value: String(s.id), label: s.name }))}
            />
          }
          moreFilters={
            <>
              <Field label="Season"><Input value={season} onChange={(e) => onSeasonChange(e.target.value)} placeholder={summary?.season || "School season"} /></Field>
              <FilterSelect icon={Users} value={list.filters.class} onChange={(v) => list.setFilter("class", v === "all" ? "" : v)} allLabel="All classes" options={(summary?.classes ?? []).map((c) => ({ value: c, label: c }))} />
              <FilterSelect icon={Layers} value={list.filters.section} onChange={(v) => list.setFilter("section", v === "all" ? "" : v)} allLabel="All sections" options={(summary?.sections ?? []).map((sec) => ({ value: sec, label: sec }))} />
              <FilterSelect icon={Shirt} value={list.filters.item_id} onChange={(v) => list.setFilter("item_id", v === "all" ? "" : v)} allLabel="All garments" options={(summary?.garments ?? []).map((g) => ({ value: String(g.item_id), label: g.item_name }))} />
            </>
          }
        />
      )}
    </div>
  );
}
