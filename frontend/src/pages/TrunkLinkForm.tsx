import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Cable, List, Loader2, MapPin, Network, NotebookPen, Save } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { FormPage } from "@/components/FormPage";
import { FormSection } from "@/components/FormSection";
import { useUnsavedChanges, useDiscardConfirm, markFormSaved } from "@/components/UnsavedChangesGuard";
import { hubApi } from "@/lib/api/mptv/hubs";
import { trunkLinkApi } from "@/lib/api/mptv/trunkLinks";
import { publishDataChange } from "@/lib/dataRefresh";
import type { Hub } from "@/types/mptv/hubs";
import type { TrunkLink } from "@/types/mptv/trunkLinks";

/**
 * Trunk link create / edit — a full page, both times.
 *
 * It was one dialog doing both jobs. A dialog has no address of its own: a
 * half-typed link could not be linked to, reloaded, or reached with Back, and
 * editing from the list threw away the list's own position and filters on the
 * way back. Edit is a page here rather than a dialog over the record for the
 * same reason create is — arriving somewhere reads as going somewhere, and the
 * two look identical because they are the same eight fields.
 *
 * Required (the controller agrees, and rejects otherwise): name, both hubs, and
 * two hubs that differ. Everything else is genuinely optional — fibre type and
 * length are frequently not known when the run is first named.
 */

const EMPTY = {
  name: "",
  from_hub_id: "",
  to_hub_id: "",
  fibre_type: "",
  length_km: "",
  status: "active" as TrunkLink["status"],
  notes: "",
};
type FormState = typeof EMPTY;

export default function TrunkLinkForm() {
  const { id } = useParams();
  const navigate = useNavigate();
  const isEdit = !!id;
  const confirmDiscard = useDiscardConfirm();

  const [hubs, setHubs]       = useState<Hub[]>([]);
  const [form, setForm]       = useState<FormState>(EMPTY);
  const [loading, setLoading] = useState(isEdit);
  const [saving, setSaving]   = useState(false);
  const [dirty, setDirty]     = useState(false);
  const [code, setCode]       = useState("");

  useUnsavedChanges(dirty, "trunk-link-form");

  useEffect(() => {
    hubApi.list({ per_page: "all" }).then((r) => setHubs(r.data ?? [])).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!id) { setForm(EMPTY); setLoading(false); return; }
    let cancelled = false;
    setLoading(true);
    trunkLinkApi.get(id)
      .then((res) => {
        const l = res.data;
        if (cancelled || !l) return;
        setCode(l.link_code);
        setForm({
          name: l.name,
          from_hub_id: String(l.from_hub_id),
          to_hub_id: String(l.to_hub_id),
          fibre_type: l.fibre_type ?? "",
          length_km: l.length_km === null ? "" : String(l.length_km),
          status: l.status,
          notes: l.notes ?? "",
        });
        // Loading the record is not the user typing in it.
        setDirty(false);
      })
      .catch((err) => {
        if (!cancelled) toast.error(err instanceof Error ? err.message : "Could not load this trunk link");
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [id]);

  const hubOptions = useMemo(
    () => hubs.map((h) => ({
      value: String(h.id),
      label: h.name,
      // Matched on but not shown, so searching by hub code finds the hub.
      keywords: h.hub_code ?? undefined,
    })),
    [hubs],
  );

  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => {
    setDirty(true);
    setForm((f) => ({ ...f, [k]: v }));
  };

  /**
   * Offer a name derived from the two hubs, so the common case is one click.
   * Only ever fills a BLANK box — it never overwrites a name already typed,
   * because a run is often called something the hub names do not say.
   */
  const suggestName = (fromId: string, toId: string, current: string) => {
    if (current.trim() !== "") return current;
    const from = hubs.find((h) => String(h.id) === fromId)?.name;
    const to   = hubs.find((h) => String(h.id) === toId)?.name;
    return from && to ? `${from} to ${to} Trunk` : current;
  };

  const leave = () => navigate(isEdit && id ? `/trunk-links/${id}` : "/trunk-links", { replace: true });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim())   { toast.error("Name the trunk, e.g. “Nemili to Senthamangalam Trunk”"); return; }
    if (!form.from_hub_id)   { toast.error("Choose the hub this trunk runs from"); return; }
    if (!form.to_hub_id)     { toast.error("Choose the hub this trunk runs to"); return; }
    if (form.from_hub_id === form.to_hub_id) { toast.error("A trunk must run between two different hubs"); return; }

    setSaving(true);
    try {
      const body = {
        name: form.name.trim(),
        from_hub_id: Number(form.from_hub_id),
        to_hub_id: Number(form.to_hub_id),
        fibre_type: form.fibre_type.trim(),
        length_km: form.length_km.trim() === "" ? null : Number(form.length_km),
        status: form.status,
        notes: form.notes.trim() || null,
      };
      const res = isEdit && id
        ? await trunkLinkApi.update(id, body)
        : await trunkLinkApi.create(body);
      toast.success(isEdit ? "Trunk link updated" : "Trunk link created");
      // The ticket form reads this list for its picker.
      publishDataChange("trunk_links", "tickets", "hubs");
      // Cleared before navigating, or the guard stops the navigation it caused.
      // setDirty alone was not enough: it only reaches the guard's registry
      // through an effect, which has not run by the time navigate() asks.
      markFormSaved("trunk-link-form");
      setDirty(false);
      const newId = res.data?.id;
      navigate(isEdit && id ? `/trunk-links/${id}` : (newId ? `/trunk-links/${newId}` : "/trunk-links"), { replace: true });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save the trunk link");
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormPage
      title={isEdit ? `Edit ${code || "Trunk Link"}` : "New Trunk Link"}
      description={
        isEdit
          ? "Changes apply everywhere this trunk appears, including faults already raised on it."
          : "Name a fibre run between two hubs so backbone faults can be raised against it."
      }
      backLabel={isEdit ? "Trunk link" : "Trunk Links"}
      onBack={() => confirmDiscard(leave)}
      headerIcon={
        <span
          className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary"
          aria-hidden="true"
        >
          <Cable className="h-6 w-6" />
        </span>
      }
      actions={
        <Button type="button" variant="outline" onClick={() => confirmDiscard(() => navigate("/trunk-links", { replace: true }))}>
          <List className="h-4 w-4" /> View Trunk Links
        </Button>
      }
    >
      {loading ? (
        <div className="space-y-5" aria-label="Loading trunk link">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="grid gap-4 sm:grid-cols-2">
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
            </div>
          ))}
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-6">
          {/* The route first, because the name is suggested from it — filling
              this section top-down leaves the name box already answered. */}
          <FormSection
            icon={MapPin}
            title="The run"
            description="Which two hubs this fibre connects."
            tone="blue"
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="tl-from">Runs from *</Label>
                <SearchableSelect
                  id="tl-from"
                  value={form.from_hub_id}
                  onValueChange={(v) => {
                    setDirty(true);
                    setForm((f) => ({
                      ...f,
                      from_hub_id: v,
                      // A run to itself is not a run; clear the other end rather
                      // than leaving an impossible pair on screen.
                      to_hub_id: f.to_hub_id === v ? "" : f.to_hub_id,
                      name: suggestName(v, f.to_hub_id === v ? "" : f.to_hub_id, f.name),
                    }));
                  }}
                  options={hubOptions}
                  placeholder="Origin hub"
                  searchPlaceholder="Hub name or code…"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="tl-to">Runs to *</Label>
                <SearchableSelect
                  id="tl-to"
                  value={form.to_hub_id}
                  onValueChange={(v) => {
                    setDirty(true);
                    setForm((f) => ({ ...f, to_hub_id: v, name: suggestName(f.from_hub_id, v, f.name) }));
                  }}
                  options={hubOptions.filter((o) => o.value !== form.from_hub_id)}
                  placeholder="Destination hub"
                  searchPlaceholder="Hub name or code…"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="tl-name">Link name *</Label>
              <Input
                id="tl-name"
                value={form.name}
                onChange={(e) => set("name", e.target.value)}
                placeholder="Nemili to Senthamangalam Trunk"
              />
              <p className="text-xs text-muted-foreground">
                Suggested from the two hubs, and yours to change — this is the name the desk picks when raising a fault.
              </p>
            </div>
          </FormSection>

          <FormSection
            icon={Network}
            title="The cable"
            description="What is in the ground, and how much of it. Both optional — a run is often named before it is measured."
            tone="violet"
          >
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="tl-fibre">Fibre</Label>
                <Input
                  id="tl-fibre"
                  placeholder="24F"
                  value={form.fibre_type}
                  onChange={(e) => set("fibre_type", e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="tl-length">Length (km)</Label>
                <Input
                  id="tl-length"
                  type="number"
                  min="0"
                  step="0.01"
                  value={form.length_km}
                  onChange={(e) => set("length_km", e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="tl-status">Status</Label>
                <Select value={form.status} onValueChange={(v) => set("status", v as TrunkLink["status"])}>
                  <SelectTrigger id="tl-status"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="active">Active</SelectItem>
                    <SelectItem value="inactive">Inactive</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  Inactive stops it being offered on new faults, without touching the faults already raised on it.
                </p>
              </div>
            </div>
          </FormSection>

          <FormSection
            icon={NotebookPen}
            title="Notes"
            description="Anything the field team needs when they get there."
            tone="amber"
          >
            <Textarea
              id="tl-notes"
              rows={3}
              value={form.notes}
              onChange={(e) => set("notes", e.target.value)}
              placeholder="Route, joint locations, access instructions"
            />
          </FormSection>

          {/* At the end of the form, where the typing ends, rather than pinned
              over it — this form is short enough to see whole. */}
          <div className="flex items-center justify-start gap-2 pt-4">
            <Button type="button" variant="outline" disabled={saving} onClick={() => confirmDiscard(leave)}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving
                ? <><Loader2 className="h-4 w-4 animate-spin mr-1" /> Saving…</>
                : <><Save className="h-4 w-4" /> {isEdit ? "Save Changes" : "Save Trunk Link"}</>}
            </Button>
          </div>
        </form>
      )}
    </FormPage>
  );
}
