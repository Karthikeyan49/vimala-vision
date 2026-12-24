import { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { AlertTriangle, Boxes, CheckCircle2, PackageCheck, Store, Truck, UserRound } from "lucide-react";
import {
  Avatar,
  Chips,
  Count,
  Empty,
  greeting,
  HeroAvatar,
  HeroBar,
  HeroStats,
  List,
  Loading,
  Pill,
  Row,
} from "@/components/mobile/Mobile";
import { useAuth } from "@/contexts/AuthContext";
import { api } from "@/lib/api/admin";
import { formatDate, inr } from "@/lib/format";
import { qty } from "@/lib/units";
import { cn } from "@/lib/utils";

export interface StallOption {
  event_id: number;
  event_no: string;
  status: string;
  open_date: string;
  close_date: string | null;
  location_id: number;
  location_name: string;
  school_name: string;
  school_id: number;
}

export interface StallHomeData {
  stalls: StallOption[];
  stall: StallOption | null;
  today?: { bills: number; net: number; cash: number; upi: number };
  since_open?: { bills: number; net: number };
  low_items?: { variant_id: number; label: string; uom: string; available: number; days_cover: number | null }[];
  low_count?: number;
  on_hand?: { uom: string; qty: number }[];
  waiting?: number;
}

const STALL_LOC_KEY = "rv_stall_location";

/* eslint-disable react-refresh/only-export-components */
export function readSavedStallLocation(): number | null {
  try {
    return Number(localStorage.getItem(STALL_LOC_KEY)) || null;
  } catch {
    return null;
  }
}

export function saveStallLocation(locationId: number): void {
  try {
    localStorage.setItem(STALL_LOC_KEY, String(locationId));
  } catch {
    // Private browsing mode
  }
}

/** Shared hook for the Stall phone app screens: loads /stall-app/home and remembers the active stall location. */
export function useStallHome() {
  const [params, setParams] = useSearchParams();
  const urlLoc = Number(params.get("location_id")) || null;
  const [locId, setLocId] = useState<number | null>(() => urlLoc ?? readSavedStallLocation());
  const [data, setData] = useState<StallHomeData | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(
    (wantLoc?: number | null) => {
      setLoading(true);
      const target = wantLoc !== undefined ? wantLoc : locId;
      api
        .get<StallHomeData>("/stall-app/home", { location_id: target || undefined })
        .then((r) => {
          setData(r.data);
          if (r.data?.stall?.location_id) {
            saveStallLocation(r.data.stall.location_id);
            setLocId(r.data.stall.location_id);
          }
        })
        .catch(() => setData({ stalls: [], stall: null }))
        .finally(() => setLoading(false));
    },
    [locId],
  );

  useEffect(() => {
    load(urlLoc ?? locId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlLoc]);

  const pickStall = (nextLocId: number) => {
    saveStallLocation(nextLocId);
    setLocId(nextLocId);
    const next = new URLSearchParams(params);
    next.set("location_id", String(nextLocId));
    setParams(next, { replace: true });
    load(nextLocId);
  };

  return { data, stall: data?.stall ?? null, stalls: data?.stalls ?? [], loading, reload: () => load(locId), pickStall };
}

/** Stall phone app — Home: this stall's sales today, stock on the way to receive, and sizes running low. */
export default function StallHome() {
  const { user, can } = useAuth();
  const { data, stall, stalls, loading, pickStall } = useStallHome();

  const firstName = (user?.name ?? "Stall").split(" ")[0];
  const onHandSummary = (data?.on_hand ?? []).map((o) => qty(o.qty, o.uom)).join(" · ") || "0 pcs";
  const waiting = data?.waiting ?? 0;
  const lowCount = data?.low_count ?? 0;
  const lowItems = data?.low_items ?? [];

  return (
    <div className="space-y-5">
      <HeroBar
        eyebrow={greeting()}
        title={firstName}
        place={stall ? `${stall.location_name} · ${stall.school_name}` : "No live stall"}
        right={<HeroAvatar name={user?.name} to="/stall-app/me" />}
      >
        {stall && (
          <HeroStats
            items={[
              { label: `Today (${data?.today?.bills ?? 0} bills)`, value: inr(data?.today?.net ?? 0, 0) },
              { label: "Since open", value: inr(data?.since_open?.net ?? 0, 0) },
              { label: "On hand", value: onHandSummary },
            ]}
          />
        )}
      </HeroBar>

      {stalls.length > 1 && stall && (
        <Chips
          value={String(stall.location_id)}
          onChange={(v) => pickStall(Number(v))}
          options={stalls.map((s) => ({ value: String(s.location_id), label: `${s.school_name} (${s.event_no})` }))}
        />
      )}

      {loading && !data ? (
        <Loading />
      ) : !stall ? (
        <Empty
          icon={Store}
          text="No live or planned stall is assigned to your login right now."
          action={
            can(["stalls.manage", "schools.view"]) ? (
              <Link to="/schools/stalls" className="text-sm font-semibold text-primary underline">
                Open Stalls in ERP
              </Link>
            ) : undefined
          }
        />
      ) : (
        <>
          {waiting > 0 || lowCount > 0 ? (
            <List title="Needs you">
              {waiting > 0 && (
                <Row
                  to="/stall-app/receive"
                  avatar={<Avatar icon={Truck} tone="sky" />}
                  title="Stock on the way"
                  sub={`${waiting} transfer${waiting === 1 ? "" : "s"} from warehouse waiting to be received`}
                  end={<Count n={waiting} />}
                />
              )}
              {lowCount > 0 && (
                <Row
                  to="/stall-app/stock"
                  avatar={<Avatar icon={AlertTriangle} tone="warning" />}
                  title="Running low at this stall"
                  sub={`${lowCount} size${lowCount === 1 ? "" : "s"} near or below minimum cover`}
                  end={<Count n={lowCount} />}
                />
              )}
            </List>
          ) : (
            <p className="flex items-center gap-2 rounded-2xl bg-success/10 px-4 py-3 text-sm font-medium text-success">
              <CheckCircle2 className="h-5 w-5" /> Everything sent is received and stock cover is healthy
            </p>
          )}

          {lowItems.length > 0 && (
            <List title="Sizes running low">
              {lowItems.map((item) => (
                <Row
                  key={item.variant_id}
                  to="/stall-app/stock"
                  avatar={<Avatar name={item.label} tone={item.available <= 0 ? "danger" : "warning"} />}
                  title={item.label}
                  sub={
                    item.days_cover !== null
                      ? item.days_cover < 1
                        ? "Sells out today"
                        : `~${item.days_cover} days cover left`
                      : "At or below minimum stock"
                  }
                  end={
                    <Pill tone={item.available <= 0 ? "danger" : "warning"}>
                      {qty(item.available, item.uom)} left
                    </Pill>
                  }
                />
              ))}
            </List>
          )}

          <section>
            <h2 className="px-1 pb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Stall actions</h2>
            <div className="grid grid-cols-3 gap-3">
              {can("stock.receive") && (
                <Link
                  to="/stall-app/receive"
                  className="flex flex-col items-center gap-2 rounded-2xl border bg-card px-2 py-4 text-center active:bg-muted/70"
                >
                  <span className={cn("flex h-14 w-14 items-center justify-center rounded-full bg-primary/10 text-primary")}>
                    <PackageCheck className="h-7 w-7" />
                  </span>
                  <span className="text-sm font-medium leading-tight">Receive stock</span>
                </Link>
              )}
              <Link
                to="/stall-app/stock"
                className="flex flex-col items-center gap-2 rounded-2xl border bg-card px-2 py-4 text-center active:bg-muted/70"
              >
                <span className="flex h-14 w-14 items-center justify-center rounded-full bg-primary/10 text-primary">
                  <Boxes className="h-7 w-7" />
                </span>
                <span className="text-sm font-medium leading-tight">Stall stock</span>
              </Link>
              <Link
                to="/stall-app/me"
                className="flex flex-col items-center gap-2 rounded-2xl border bg-card px-2 py-4 text-center active:bg-muted/70"
              >
                <span className="flex h-14 w-14 items-center justify-center rounded-full bg-violet-500/10 text-violet-600">
                  <UserRound className="h-7 w-7" />
                </span>
                <span className="text-sm font-medium leading-tight">Stall & me</span>
              </Link>
            </div>
          </section>

          <List title="Stall details">
            <Row
              avatar={<Avatar icon={Store} tone="primary" />}
              title={stall.school_name}
              meta={stall.event_no}
              sub={`Open ${formatDate(stall.open_date)}${stall.close_date ? ` – ${formatDate(stall.close_date)}` : ""}`}
              end={<Pill tone={stall.status === "open" ? "success" : "warning"}>{stall.status}</Pill>}
            />
          </List>
        </>
      )}
    </div>
  );
}
