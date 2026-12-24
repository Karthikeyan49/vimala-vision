import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Boxes, PackageCheck } from "lucide-react";
import {
  Avatar,
  Chips,
  Empty,
  Fab,
  HeroAvatar,
  HeroBar,
  List,
  Loading,
  Pill,
  Row,
  SearchBox,
} from "@/components/mobile/Mobile";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { api } from "@/lib/api/admin";
import { qty } from "@/lib/units";
import { useStallHome } from "./StallHome";

interface StallStockRow {
  id: string;
  variant_id: number;
  variant_sku: string;
  size: string | null;
  colour: string | null;
  item_id: number;
  item_name: string;
  item_type: string;
  uom: string;
  on_hand: number;
  reserved: number;
  available: number;
  in_transit: number;
  preparation?: number;
  quarantine?: number;
  lots: string | null;
  low: boolean;
}

/** Stall phone app — Stock: server-paginated stock on hand, preparation & quarantine visibility, and Request stock action. */
export default function StallStock() {
  const { user, can } = useAuth();
  const navigate = useNavigate();
  const { stall, loading: stallLoading } = useStallHome();
  const [params] = useSearchParams();
  const [rows, setRows] = useState<StallStockRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<string>(() => params.get("filter") ?? "");

  const locId = stall?.location_id ?? null;

  useEffect(() => {
    setPage(1);
  }, [locId, filter, search]);

  useEffect(() => {
    if (!locId) {
      setRows([]);
      setTotal(0);
      setLoading(false);
      return;
    }
    let current = true;
    setLoading(true);
    api
      .get<StallStockRow[]>("/stock", {
        location_id: locId,
        category: filter && filter !== "low" ? filter : undefined,
        only: filter === "low" ? "low" : "nonzero",
        search: search.trim() || undefined,
        page,
        per_page: 30,
      })
      .then((r) => {
        if (!current) return;
        setRows(r.data ?? []);
        const pg = (r as { pagination?: { total?: number; total_pages?: number } }).pagination;
        setTotal(pg?.total ?? (r.data ?? []).length);
        setTotalPages(pg?.total_pages ?? 1);
      })
      .catch(() => {
        if (!current) return;
        setRows([]);
        setTotal(0);
      })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [locId, filter, search, page]);

  const requestStock = (r: StallStockRow) => {
    navigate("/inventory/transfers/new", {
      state: {
        newTransfer: true,
        to: locId,
        variant: { id: r.variant_id, label: `${r.item_name}${r.size ? ` · ${r.size}` : ""}`, uom: r.uom },
      },
    });
  };

  return (
    <div className="space-y-4">
      <HeroBar
        className="mb-3"
        eyebrow={`${total} size${total === 1 ? "" : "s"} & rolls`}
        title="Stall stock"
        place={stall ? `${stall.location_name} · ${stall.school_name}` : "No live stall"}
        right={<HeroAvatar name={user?.name} to="/stall-app/me" />}
      >
        <SearchBox onHero value={search} onChange={setSearch} placeholder="Search uniform, size, SKU or roll…" />
      </HeroBar>

      <Chips
        value={filter}
        onChange={setFilter}
        options={[
          { value: "", label: "All" },
          { value: "garment", label: "Uniforms (pcs)" },
          { value: "fabric", label: "Rolls (m)" },
          { value: "cut_kit", label: "Cut kits (sets)" },
          { value: "essential", label: "Essentials" },
          { value: "accessory", label: "Accessories" },
          { value: "low", label: "Running low" },
        ]}
      />

      {stallLoading || loading ? (
        <Loading />
      ) : rows.length === 0 ? (
        <Empty
          icon={Boxes}
          text={search || filter ? "No stock at this stall matches your filter" : "No stock at this stall yet"}
        />
      ) : (
        <>
          <List>
            {rows.map((r) => (
              <Row
                key={r.id}
                avatar={<Avatar name={r.size || r.item_name} tone={r.low ? "warning" : r.available > 0 ? "primary" : "muted"} />}
                title={`${r.item_name}${r.size ? ` · Size ${r.size}` : ""}`}
                meta={r.variant_sku}
                sub={
                  [
                    r.lots ? `Roll ${r.lots}` : null,
                    r.in_transit > 0 ? `${qty(r.in_transit, r.uom)} on the way` : null,
                    (r.preparation ?? 0) > 0 ? `${qty(r.preparation!, r.uom)} in preparation` : null,
                    (r.quarantine ?? 0) > 0 ? `${qty(r.quarantine!, r.uom)} in quarantine` : null,
                  ]
                    .filter(Boolean)
                    .join(" · ") || (r.uom === "m" ? "Fabric roll" : "Ready stock")
                }
                end={
                  <div className="flex flex-col items-end gap-1">
                    <Pill tone={r.low ? "warning" : r.available > 0 ? "success" : "danger"}>
                      {qty(r.available, r.uom)}
                    </Pill>
                    {r.low && can("stock.transfer") && (
                      <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => requestStock(r)}>
                        Request stock
                      </Button>
                    )}
                  </div>
                }
              />
            ))}
          </List>
          {totalPages > 1 && (
            <div className="flex items-center justify-between gap-2 pt-1 text-xs text-muted-foreground">
              <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</Button>
              <span>Page {page} of {totalPages}</span>
              <Button size="sm" variant="outline" disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>Next</Button>
            </div>
          )}
        </>
      )}

      {can("stock.receive") && <Fab to="/stall-app/receive" icon={PackageCheck} label="Receive stock" />}
    </div>
  );
}
