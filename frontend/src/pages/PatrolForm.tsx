import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { SearchableMultiSelect } from "@/components/ui/searchable-multi-select";
import { FormPage } from "@/components/FormPage";
import { FormDivider, FormGrid, FormRow } from "@/components/FormGrid";
import { useDiscardConfirm, useUnsavedChanges } from "@/components/UnsavedChangesGuard";
import { employeeApi } from "@/lib/api/mptv/employees";
import { hubApi } from "@/lib/api/mptv/hubs";
import { patrolApi } from "@/lib/api/mptv/patrol";
import { humanise } from "@/lib/mptv";
import type { PatrolStatus } from "@/types/mptv/common";
import type { Employee } from "@/types/mptv/employees";
import type { Hub } from "@/types/mptv/hubs";
import type { PatrolDayDetail } from "@/types/mptv/patrol";

/**
 * Patrol day — plan one, or change one already planned.
 *
 * Two things were missing and both are here. A patrol could not be edited at
 * all: the date, the title, the lead and the notes were fixed at the moment of
 * creation, so a round moved to the following Tuesday had to be deleted and
 * re-planned, taking any findings already recorded with it.
 *
 * And the round was never a choice. Creating a patrol seeded every active hub,
 * which is right for the full district sweep §9.5 describes and wrong for every
 * half-day round anybody actually walks. The hubs are picked here, and on an
 * existing patrol the picker is seeded from THAT patrol's rows — the server
 * reconciles against `patrol_day_id`, so one patrol's round can never disturb
 * another's.
 *
 * A hub already walked cannot be taken off the round; the server refuses and
 * names it, because its findings are the record of what the round found.
 */

interface FormState {
  patrol_date: string;
  patrol_time: string;
  title: string;
  led_by: string;
  status: PatrolStatus;
  notes: string;
  staff_ids: string[];
  hub_ids: string[];
}

const EMPTY: FormState = {
  patrol_date: "",
  patrol_time: "",
  title: "",
  led_by: "",
  status: "planned",
  notes: "",
  staff_ids: [],
  hub_ids: [],
};

const STATUSES: PatrolStatus[] = ["planned", "in_progress", "completed", "cancelled"];

function PatrolFormInner({ patrol, onDone, onCancel }: {
  patrol?: PatrolDayDetail | null;
  onDone: (id: number) => void;
  onCancel: () => void;
}) {
  const isEdit = !!patrol;

  const seed = useMemo<FormState>(() => (patrol
    ? {
        patrol_date: patrol.patrol_date ?? "",
        // Already HH:MM from the API. An <input type="time"> reads and writes
        // exactly that, so nothing here reformats it and nothing can drift.
        patrol_time: patrol.patrol_time ?? "",
        title: patrol.title ?? "",
        led_by: patrol.led_by ? String(patrol.led_by) : "",
        status: patrol.status ?? "planned",
        notes: patrol.notes ?? "",
        // The lead is not one of the others, on the way in as well as on the
        // way out: a patrol saved before that rule existed can carry them in
        // both places, and seeding the picker with a value it no longer offers
        // would leave the duplicate invisible on the one form that can fix it.
        staff_ids: (patrol.staff ?? [])
          .map((s) => String(s.employee_id))
          .filter((sid) => !patrol.led_by || sid !== String(patrol.led_by)),
        // The round as it stands on THIS patrol — not every hub, and not
        // another patrol's.
        hub_ids: (patrol.visits ?? []).map((v) => String(v.hub_id)),
      }
    : EMPTY), [patrol]);

  const [form, setForm]   = useState<FormState>(seed);
  const [saved, setSaved] = useState<FormState>(seed);
  const [hubs, setHubs]   = useState<Hub[]>([]);
  const [staff, setStaff] = useState<Employee[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    hubApi.list({ per_page: "all" })
      .then((res) => {
        const rows = res.data ?? [];
        setHubs(rows);
        /*
         * A new patrol starts with NOTHING ticked.
         *
         * This used to pre-select every active hub, on the reading that §9.5's
         * full sweep was the normal round and the picker only narrowed it. In
         * practice that is the wrong default: the planner has to notice what was
         * chosen for them and untick most of it, and a box already ticked reads
         * as a decision somebody made rather than one still to make. Ticking the
         * few hubs a round actually covers is the smaller, more honest act.
         *
         * `saved` is left alone for the same reason it always was — an untouched
         * form must not read as dirty, and both now start empty together.
         */
      })
      .catch(() => toast.error("Could not load hubs — a patrol needs at least one"));
    employeeApi.list({ status: "active", per_page: "all" })
      .then((res) => setStaff(res.data ?? []))
      .catch(() => undefined);
    // Hubs and staff do not depend on whether this is a create or an edit;
    // keyed on nothing so an edit's async `patrol` arriving does not refetch.
  }, []);

  const hubOptions = useMemo(
    () => hubs.map((h) => ({
      value: String(h.id),
      label: h.name,
      keywords: [h.hub_code, h.area, h.status !== "active" ? "inactive" : ""].filter(Boolean).join(" "),
    })),
    [hubs],
  );

  const staffOptions = useMemo(
    () => staff.map((e) => ({
      value: String(e.id),
      label: e.name,
      keywords: [e.phone, e.designation, e.hub_name].filter(Boolean).join(" "),
    })),
    [staff],
  );

  /*
   * Who walks it, less whoever is leading it.
   *
   * The lead walks the round too — the field below reads "besides the lead" —
   * so offering them again is offering to book one person onto one patrol
   * twice. The list is derived from the current lead rather than filtered at
   * the moment of choosing, so changing the lead puts the previous one back on
   * offer and takes the new one off, with no third state to keep in step.
   */
  const walkerOptions = useMemo(
    () => staffOptions.filter((o) => o.value !== form.led_by),
    [staffOptions, form.led_by],
  );

  /*
   * Setting the lead also takes them off the walkers, in the data.
   *
   * Hiding the option alone would leave a patrol already carrying that person
   * as a walker still carrying them — saved before the lead was chosen, or
   * saved by an older build — and the duplicate would survive every edit while
   * being invisible on the form that could fix it.
   */
  const setLedBy = (value: string) =>
    setForm((f) => ({
      ...f,
      led_by: value,
      staff_ids: value ? f.staff_ids.filter((sid) => sid !== value) : f.staff_ids,
    }));

  const dirty = !saving && JSON.stringify(form) !== JSON.stringify(saved);
  useUnsavedChanges(dirty, "patrol-form");
  const confirmDiscard = useDiscardConfirm();

  const set = <K extends keyof FormState>(k: K, v: FormState[K]) =>
    setForm((f) => ({ ...f, [k]: v }));

  /**
   * Hubs already walked on this patrol.
   *
   * Shown as a warning before the save rather than only as the server's 409, so
   * the picker explains itself at the moment the hub is unticked.
   */
  const strandedHubs = useMemo(() => {
    if (!patrol) return [];
    const keep = new Set(form.hub_ids);
    return (patrol.visits ?? [])
      .filter((v) => !keep.has(String(v.hub_id)))
      .filter((v) => v.visited_at || (v.findings ?? "").trim() || v.hub_condition !== "ok")
      .map((v) => v.hub_name);
  }, [patrol, form.hub_ids]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.patrol_date) { toast.error("Pick the patrol date"); return; }
    if (form.hub_ids.length === 0) { toast.error("Pick at least one hub for this patrol"); return; }
    if (strandedHubs.length > 0) {
      toast.error(`Already recorded on this patrol: ${strandedHubs.join(", ")}. Leave them on the round.`);
      return;
    }

    setSaving(true);
    try {
      const common = {
        patrol_date: form.patrol_date,
        // Sent even when blank: "" is how the API is told a round no longer has
        // a set time, and omitting it would silently keep the old one.
        patrol_time: form.patrol_time,
        title: form.title.trim(),
        led_by: form.led_by ? Number(form.led_by) : 0,
        notes: form.notes.trim(),
        staff_ids: form.staff_ids.map(Number),
        hub_ids: form.hub_ids.map(Number),
      };

      if (patrol) {
        await patrolApi.update(patrol.id, { ...common, status: form.status });
        toast.success("Patrol updated");
        setSaved(form);
        onDone(patrol.id);
      } else {
        const res = await patrolApi.create({
          ...common,
          // Blank means "name it after the date" — the server does that, and
          // sending "" rather than undefined would save an empty title.
          title: form.title.trim() || undefined,
          led_by: form.led_by ? Number(form.led_by) : undefined,
          notes: form.notes.trim() || undefined,
        });
        toast.success(`Patrol day planned — ${form.hub_ids.length} hub${form.hub_ids.length === 1 ? "" : "s"} on the round`);
        setSaved(form);
        if (res.data?.id) onDone(res.data.id);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save the patrol");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-6">
      <FormGrid>
        <FormRow label="Date" required htmlFor="p-date">
          <Input id="p-date" type="date" className="sm:w-56" value={form.patrol_date}
                 onChange={(e) => set("patrol_date", e.target.value)} />
        </FormRow>
        <FormRow label="Time" htmlFor="p-time" hint="When the round starts. Leave blank for a day's work with no set time.">
          <Input id="p-time" type="time" className="sm:w-56" value={form.patrol_time}
                 onChange={(e) => set("patrol_time", e.target.value)} />
        </FormRow>
        <FormRow label="Title" htmlFor="p-title" hint="Leave blank to name it after the date.">
          <Input id="p-title" value={form.title}
                 placeholder="e.g. North hubs — morning round"
                 onChange={(e) => set("title", e.target.value)} />
        </FormRow>
        <FormRow label="Led by" htmlFor="p-led-by">
          <SearchableSelect
            id="p-led-by"
            value={form.led_by}
            onValueChange={setLedBy}
            options={staffOptions}
            placeholder="Who is leading it"
            searchPlaceholder="Search staff…"
            emptyText="No staff match"
            className="sm:w-80"
          />
        </FormRow>
        {isEdit && (
          <FormRow label="Status" htmlFor="p-status">
            <Select value={form.status} onValueChange={(v) => set("status", v as PatrolStatus)}>
              <SelectTrigger id="p-status" className="sm:w-56"><SelectValue /></SelectTrigger>
              <SelectContent>
                {STATUSES.map((s) => (
                  <SelectItem key={s} value={s}>{humanise(s)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </FormRow>
        )}

        <FormDivider label="The round" />

        <FormRow
          label="Hubs on this patrol"
          required
          htmlFor="p-hubs"
          hint={`${form.hub_ids.length} of ${hubs.length} chosen. Each one becomes a line on the checklist.`}
        >
          <SearchableMultiSelect
            id="p-hubs"
            values={form.hub_ids}
            onValuesChange={(v) => set("hub_ids", v)}
            options={hubOptions}
            placeholder="Choose the hubs"
            searchPlaceholder="Search hub, code or area…"
            emptyText="No hubs match"
          />
        </FormRow>

        {strandedHubs.length > 0 && (
          <p className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
            {strandedHubs.join(", ")} {strandedHubs.length === 1 ? "has" : "have"} already been
            recorded on this patrol. Taking {strandedHubs.length === 1 ? "it" : "them"} off would
            throw the findings away, so the save will be refused — put
            {strandedHubs.length === 1 ? " it" : " them"} back on the round.
          </p>
        )}

        <FormRow
          label="Who walks it"
          htmlFor="p-staff"
          hint="Besides the lead. Their patrol history is a query on this."
        >
          <SearchableMultiSelect
            id="p-staff"
            values={form.staff_ids}
            onValuesChange={(v) => set("staff_ids", v)}
            options={walkerOptions}
            placeholder="Nobody else"
            searchPlaceholder="Search staff…"
            emptyText="No staff match"
          />
        </FormRow>

        <FormDivider label="Notes" />

        <FormRow label="Notes" htmlFor="p-notes">
          <Textarea id="p-notes" rows={3} value={form.notes}
                    onChange={(e) => set("notes", e.target.value)}
                    placeholder="What this round is for" />
        </FormRow>
      </FormGrid>

      <div className="flex justify-start gap-2 pt-4">
        <Button type="button" variant="outline" onClick={() => confirmDiscard(onCancel)} disabled={saving}>
          Cancel
        </Button>
        <Button type="submit" disabled={saving}>
          {saving
            ? <><Loader2 className="h-4 w-4 animate-spin" /> Saving…</>
            : (isEdit ? "Save Changes" : "Plan patrol")}
        </Button>
      </div>
    </form>
  );
}

/**
 * Editing a patrol day, in place — the same inner form the page uses.
 *
 * Creating still opens /patrols/new. Editing a patrol is usually one field
 * (the date moved, a hub was added), and making somebody leave the list to do
 * it costs them the filters they arrived with.
 */

export default function PatrolFormPage() {
  const { id }   = useParams();
  const navigate = useNavigate();
  const isEdit   = !!id;
  const confirmDiscard = useDiscardConfirm();

  const [patrol, setPatrol]   = useState<PatrolDayDetail | null>(null);
  const [loading, setLoading] = useState(isEdit);

  useEffect(() => {
    if (!id) return;
    setLoading(true);
    patrolApi.get(id)
      .then((res) => setPatrol(res.data))
      .catch((err) => {
        toast.error(err instanceof Error ? err.message : "Could not load that patrol");
        navigate("/patrols", { replace: true });
      })
      .finally(() => setLoading(false));
  }, [id, navigate]);

  const back = () => navigate(isEdit && id ? `/patrols/${id}` : "/patrols", { replace: true });

  const formPage = (
    <FormPage
      title={isEdit ? "Edit patrol day" : "Plan a patrol day"}
      description={isEdit
        ? "Changes apply to this patrol only. Hubs already recorded stay on the round."
        : "Pick the day and the hubs to walk. Each hub becomes a line on the checklist."}
      onBack={() => confirmDiscard(back)}
      backLabel={isEdit ? "Patrol" : "Patrol Days"}
    >
      {loading ? (
        <div className="space-y-5">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="grid gap-3 sm:grid-cols-2">
              <Skeleton className="h-4 w-28" />
              <Skeleton className="h-9 w-full" />
            </div>
          ))}
        </div>
      ) : (
        <PatrolFormInner
          key={patrol?.id ?? "new"}
          patrol={patrol}
          // Straight to the checklist: planning a patrol and walking it are the
          // same sitting, and the next thing wanted is never the list again.
          onDone={(patrolId) => navigate(`/patrols/${patrolId}`, { replace: true })}
          onCancel={back}
        />
      )}
    </FormPage>
  );

  // Create and edit are both pages. Editing used to open a dialog over the
  // list, so the same form looked like two different features depending on how
  // you arrived; the route is now the single answer either way.
  return formPage;
}
