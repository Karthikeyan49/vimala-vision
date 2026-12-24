import { useCallback, useEffect, useState } from "react";
import { useUnsavedChanges } from "@/components/UnsavedChangesGuard";
import {
  ExternalLink,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Star,
  Trash2,
} from "lucide-react";
import { Screen } from "@/components/erp/Screen";
import { Panel } from "@/components/erp/Panel";
import { NoAccess } from "@/components/NoAccess";
import { Field } from "@/components/raymond/Field";
import { StatusBadge } from "@/components/StatusBadge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { api } from "@/lib/api/admin";
import { confirmAction } from "@/lib/confirm";
import { errorMessage } from "@/lib/api/errors";
import { formatDateTime } from "@/lib/format";

interface SavedKey {
  id: number;
  hint: string;
  status: "ok" | "invalid" | "no_credit" | "network" | "other" | string;
  note?: string | null;
  checked_at?: string | null;
  models: string[];
}

interface ProviderInfo {
  id: string;
  name: string;
  keys_url: string;
  configured: boolean;
  main: boolean;
  order: number;
  status: string | null;
  models: string[];
  keys: SavedKey[];
  max_keys: number;
}

interface AiSettingsResponse {
  providers: ProviderInfo[];
  server_keys: string[];
  ai: boolean;
  /** Plain mode: the saved keys stay, but no AI call is made. */
  offline?: boolean;
}

function statusBadge(status: string | null) {
  switch (status) {
    case "ok":
      return <StatusBadge value="active" label="Working" />;
    case "invalid":
      return <StatusBadge value="failed" label="Key refused" />;
    case "no_credit":
      return <StatusBadge value="overdue" label="No credit" />;
    case "network":
      return <StatusBadge value="pending" label="Could not reach" />;
    default:
      return <StatusBadge value="inactive" label="Not set" />;
  }
}

export default function AiSettingsPage() {
  const { can } = useAuth();
  const [data, setData] = useState<AiSettingsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [keyInputs, setKeyInputs] = useState<Record<string, string>>({});
  useUnsavedChanges(Object.values(keyInputs).some(Boolean), "ai-key-inputs");
  const [openAdd, setOpenAdd] = useState<Record<string, boolean>>({});
  const [notice, setNotice] = useState<string>("");
  const [error, setError] = useState<string>("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const r = await api.get<AiSettingsResponse>("/intelligence/ai-settings");
      setData(r.data);
    } catch (e) {
      setError(errorMessage(e, "Failed to load AI settings"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (can("ai.manage")) void load();
  }, [can, load]);

  if (!can("ai.manage")) return <NoAccess />;

  const saveKey = async (provider: string) => {
    const raw = (keyInputs[provider] || "").trim();
    if (!raw || busy) return;
    setBusy(`save-${provider}`);
    setError("");
    setNotice("");
    try {
      const r = await api.post<AiSettingsResponse>("/intelligence/ai-settings", {
        provider,
        key: raw,
      });
      setData(r.data);
      setKeyInputs((prev) => ({ ...prev, [provider]: "" }));
      setOpenAdd((prev) => ({ ...prev, [provider]: false }));
      setNotice(r.message || "Key checked and saved encrypted.");
    } catch (e) {
      setError(errorMessage(e, "Could not verify or save that key"));
    } finally {
      setBusy(null);
    }
  };

  const checkKey = async (id: number) => {
    if (busy) return;
    setBusy(`check-${id}`);
    setError("");
    setNotice("");
    try {
      const r = await api.post<AiSettingsResponse>("/intelligence/ai-settings/check", { key_id: id });
      setData(r.data);
      setNotice(r.message || "Key checked.");
    } catch (e) {
      setError(errorMessage(e, "Could not check the key"));
    } finally {
      setBusy(null);
    }
  };

  const makeMain = async (provider: string) => {
    if (busy) return;
    setBusy(`main-${provider}`);
    setError("");
    setNotice("");
    try {
      const r = await api.post<AiSettingsResponse>("/intelligence/ai-settings/main", { provider });
      setData(r.data);
      setNotice(r.message || "Main provider updated.");
    } catch (e) {
      setError(errorMessage(e, "Could not change main provider"));
    } finally {
      setBusy(null);
    }
  };

  const setOffline = async (offline: boolean) => {
    if (busy) return;
    setBusy("offline");
    setError("");
    setNotice("");
    try {
      const r = await api.post<AiSettingsResponse>("/intelligence/ai-settings/offline", { offline });
      setData(r.data);
      setNotice(r.message || (offline ? "Plain mode is on." : "Plain mode is off."));
    } catch (e) {
      setError(errorMessage(e, "Could not change plain mode"));
    } finally {
      setBusy(null);
    }
  };

  const removeKey = async (id: number, hint: string) => {
    if (busy) return;
    if (!(await confirmAction({ title: `Remove key ${hint}?`, body: "This provider key will be removed and will no longer be available for AI requests.", confirmLabel: "Remove", destructive: true }))) return;
    setBusy(`rm-${id}`);
    setError("");
    setNotice("");
    try {
      const r = await api.post<AiSettingsResponse>("/intelligence/ai-settings/remove", { key_id: id });
      setData(r.data);
      setNotice(r.message || "Key removed.");
    } catch (e) {
      setError(errorMessage(e, "Could not remove key"));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Screen
      code="AI-03"
      title="AI Settings"
      subtitle="Connect an AI company, or work without one" description="Use Google Gemini, OpenAI ChatGPT, Anthropic Claude or Groq. Keys are stored safely and only the last 4 characters are shown."
    >
      <div className="space-y-4 max-w-4xl">
        <Panel
          title={data?.offline ? "Plain mode is on — saved keys are kept but not used" : data?.ai ? "AI is active" : "Working in plain mode (no AI key needed)"}
          icon={ShieldCheck}
          action={<StatusBadge value={data?.ai ? "active" : "inactive"} label={data?.offline ? "Plain mode" : data?.ai ? "Connected" : "No key set"} />}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1 basis-64 space-y-1 text-sm text-muted-foreground">
              <p>You can save up to 5 keys for each company. If the main one is busy, the next one answers.</p>
              {data?.server_keys && data.server_keys.length > 0 && (
                <p>
                  Keys already set on the server: <strong>{data.server_keys.join(", ")}</strong>.
                </p>
              )}
            </div>
            <Button type="button" variant="outline" size="sm" disabled={!data || !!busy} onClick={() => void setOffline(!data?.offline)} title="Plain mode answers only from your own records and never calls an AI provider. Your saved keys are not removed.">
              {busy === "offline" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              {data?.offline ? "Use the AI again" : "Switch to plain mode"}
            </Button>
          </div>
        </Panel>

        {notice && (
          <div className="rounded-lg border border-success/30 bg-success/10 px-4 py-3 text-sm text-success">
            {notice}
          </div>
        )}
        {error && (
          <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            {error}
          </div>
        )}

        {loading && !data ? (
          <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin text-primary" />
            Loading…
          </div>
        ) : (
          <div className="space-y-3">
            {(data?.providers || []).map((p) => {
              const canAddMore = p.keys.length < p.max_keys;
              const showForm = !p.configured || openAdd[p.id];
              return (
                <Panel
                  key={p.id}
                  title={p.name}
                  subtitle={`${p.keys.length} of ${p.max_keys} keys saved`}
                  icon={KeyRound}
                  action={
                    <>
                      {p.main && p.configured && (
                        <Badge variant="default" className="gap-1 text-xs">
                          <Star className="h-3 w-3" /> Main one
                        </Badge>
                      )}
                      {statusBadge(p.status)}
                      {p.configured && !p.main && (
                        <Button variant="outline" size="sm" disabled={Boolean(busy)} onClick={() => void makeMain(p.id)}>
                          {busy === `main-${p.id}` ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : <Star className="mr-1 h-3 w-3" />}
                          Make main
                        </Button>
                      )}
                      {p.configured && canAddMore && !showForm && (
                        <Button variant="outline" size="sm" onClick={() => setOpenAdd((prev) => ({ ...prev, [p.id]: true }))}>
                          <Plus className="mr-1 h-3 w-3" />
                          Add another key
                        </Button>
                      )}
                    </>
                  }
                >
                  {p.keys.length > 0 && (
                    <div className="divide-y rounded-lg border bg-background/60">
                      {p.keys.map((k) => (
                        <div key={k.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                          <div className="space-y-0.5">
                            <div className="flex items-center gap-2">
                              <span className="font-mono font-semibold">{k.hint}</span>
                              {statusBadge(k.status)}
                              {k.models.length > 0 && (
                                <span className="text-xs text-muted-foreground">
                                  Models: {k.models.join(", ")}
                                </span>
                              )}
                            </div>
                            {k.note && <div className="text-xs text-muted-foreground">{k.note}</div>}
                            {k.checked_at && (
                              <div className="text-xs text-muted-foreground">
                                Checked {formatDateTime(k.checked_at)}
                              </div>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5">
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={Boolean(busy)}
                              onClick={() => void checkKey(k.id)}
                            >
                              {busy === `check-${k.id}` ? (
                                <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                              ) : (
                                <RefreshCw className="mr-1 h-3 w-3" />
                              )}
                              Check
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              aria-label={`Remove key ${k.hint}`}
                              className="text-destructive hover:text-destructive"
                              disabled={Boolean(busy)}
                              onClick={() => void removeKey(k.id, k.hint)}
                            >
                              {busy === `rm-${k.id}` ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Trash2 className="h-3.5 w-3.5" />
                              )}
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {showForm && canAddMore && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void saveKey(p.id);
                      }}
                      className="flex flex-wrap items-end gap-2 pt-1"
                    >
                      <Field label="API key" className="flex-1 min-w-[240px]">
                        <Input
                          type="password"
                          autoComplete="off"
                          value={keyInputs[p.id] || ""}
                          onChange={(e) => setKeyInputs((prev) => ({ ...prev, [p.id]: e.target.value }))}
                          placeholder={
                            p.id === "gemini"
                              ? "e.g. AIzaSy..."
                              : p.id === "anthropic"
                                ? "e.g. sk-ant-..."
                                : p.id === "groq"
                                  ? "e.g. gsk_..."
                                  : "e.g. sk-..."
                          }
                          className="font-mono"
                        />
                      </Field>
                      <Button
                        type="submit"
                        size="sm"
                        disabled={Boolean(busy) || (keyInputs[p.id] || "").trim().length < 20}
                      >
                        {busy === `save-${p.id}` && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                        Save & check
                      </Button>
                      {p.configured && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => setOpenAdd((prev) => ({ ...prev, [p.id]: false }))}
                        >
                          Cancel
                        </Button>
                      )}
                    </form>
                  )}
                  <a
                    href={p.keys_url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                  >
                    Get a key from {p.name} <ExternalLink className="h-3 w-3" />
                  </a>
                </Panel>
              );
            })}
          </div>
        )}
      </div>
    </Screen>
  );
}
