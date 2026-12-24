import { useCallback, useState } from "react";
import { useNavigate } from "react-router-dom";
import { IndianRupee, Search, Wallet } from "lucide-react";
import { ListAvatar } from "@/components/ListAvatar";
import { RecordListPage } from "@/components/RecordListPage";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { ScrollableX } from "@/components/ui/scrollable-x";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/SearchSelect";
import { StatCard } from "@/components/StatCard";
import { PaginationBar } from "@/components/PaginationBar";
import { SortableHeader } from "@/components/SortableHeader";
import { useServerList } from "@/hooks/useServerList";
import { customerDuesApi } from "@/lib/api/mptv/sales";
import { formatDate, inr } from "@/lib/mptv";
import { cn } from "@/lib/utils";
import type { CustomerDueRow } from "@/types/mptv/sales";
import { ROW_OPEN_CLASS, rowOpenProps } from "@/lib/rowNav";
import { EmptyTableRow } from "@/components/EmptyTableRow";
import { ExportDialog } from "@/components/ExportDialog";
import { ExportMenu } from "@/components/ExportMenu";
import type { ExportColumn } from "@/lib/exportCsv";

/**
 * Customer dues — what direct customers owe on their sales.
 *
 * THE SIGN IS THE MEANING and this page must never hide it:
 *   positive  the customer owes us
 *   negative  we owe the customer
 *
 * So a negative balance is drawn as "we owe them", not as a smaller debt with
 * a minus sign somebody will read past. Every balance here is summed from the
 * ledger on read — nothing is stored, so a corrected line corrects the total.
 */
export default function CustomerDues() {
  const navigate = useNavigate();

  const fetchDues = useCallback(
    (params: Record<string, string>) => customerDuesApi.list({ ...params, party: "customer" }),
    [],
  );
  const list = useServerList<CustomerDueRow>(fetchDues, {
    defaultSort: "balance",
    defaultDir: "desc",
    filterKeys: ["outstanding"],
  });

  const [exportOpen, setExportOpen] = useState(false);
  const exportColumns: Array<ExportColumn<CustomerDueRow>> = [
    { key: "operator", label: "Customer", value: (r) => r.name },
    { key: "code", label: "Customer code", value: (r) => r.operator_code },
    { key: "area", label: "Locality", value: (r) => r.area },
    { key: "last", label: "Last entry", value: (r) => r.last_entry },
    { key: "balance", label: "Balance", value: (r) => Number(r.balance ?? 0) },
    // The phone is who to ring about the balance; the entry count says how much
    // is behind it. Both already come back on the row.
    { key: "phone",   label: "Phone",   value: (r) => r.phone ?? "", offByDefault: true },
    { key: "entries", label: "Entries", value: (r) => Number(r.entry_count ?? 0), offByDefault: true },
    // Which way it points, in words. A minus sign in a spreadsheet column is
    // easy to read past.
    { key: "direction", label: "Direction",
      value: (r) => (r.balance > 0 ? "Owes us" : r.balance < 0 ? "We owe" : "Settled"),
      offByDefault: true },
  ];

  // Owed-to-us and owed-by-us are reported separately. Netting them into one
  // figure would let a large debt and a large credit cancel into a reassuring
  // zero that describes nobody's actual position.
  const owedToUs = list.rows.filter((r) => r.balance > 0).reduce((s, r) => s + r.balance, 0);
  const owedByUs = list.rows.filter((r) => r.balance < 0).reduce((s, r) => s + r.balance, 0);

  return (
    <RecordListPage>
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Customer dues</h1>
          <p className="text-sm text-muted-foreground mt-1">
            What customers still owe on their sales, and anything owed back to them.
          </p>
        </div>
        <ExportMenu onExport={() => setExportOpen(true)} ariaLabel="More dues actions" />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatCard title="Customers with a balance"
                  value={String(list.rows.length)}
                  subtitle="on this page" icon={Wallet} />
        <StatCard title="Owed to us" value={inr(owedToUs)}
                  subtitle="credit sales not yet settled" icon={IndianRupee}
                  subtitleColor={owedToUs > 0 ? "primary" : "muted"} />
        <StatCard title="We owe" value={inr(Math.abs(owedByUs))}
                  subtitle={owedByUs < 0 ? "paid ahead or credit" : "nothing outstanding"}
                  icon={IndianRupee} subtitleColor={owedByUs < 0 ? "primary" : "muted"} />
      </div>

      <div data-list-card="" className="bg-card rounded-xl border shadow-sm">
        <div data-list-filters="" className="p-4 border-b flex flex-col sm:flex-row sm:items-center gap-3 justify-between">
          <h2 className="text-base font-semibold text-card-foreground">Balances</h2>
          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input className="pl-9 w-full sm:w-64"
                     placeholder="Customer name or code…"
                     value={list.search} onChange={(e) => list.setSearch(e.target.value)} />
            </div>
            <Select value={list.filters.outstanding || "all"}
                    onValueChange={(v) => list.setFilter("outstanding", v)}>
              <SelectTrigger className="w-full sm:w-44"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All customers</SelectItem>
                <SelectItem value="1">Still owed</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        <ScrollableX>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                <SortableHeader label="Customer" sortKey="operator" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <th className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-muted-foreground">Locality</th>
                <SortableHeader label="Last entry" sortKey="last"  activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
                <SortableHeader label="Balance"  sortKey="balance" activeSort={list.sort} dir={list.dir} onSort={list.toggleSort} />
              </tr>
            </thead>
            <tbody>
              {list.loading && Array.from({ length: 5 }).map((_, i) => (
                <tr key={i} className="border-b">
                  {Array.from({ length: 4 }).map((__, j) => (
                    <td key={j} className="py-3 px-4"><Skeleton className="h-4 w-24" /></td>
                  ))}
                </tr>
              ))}

              {!list.loading && list.rows.length === 0 && (
                <EmptyTableRow
                  colSpan={4}
                  message="No customer owes anything, and nothing is owed to one"
                />
              )}

              {!list.loading && list.rows.map((r) => (
                <tr key={r.id} className={ROW_OPEN_CLASS}
                    {...rowOpenProps(() => navigate(`/sales/dues/${r.id}`))}>
                  <td className="py-3 px-4 text-card-foreground">
                    <div data-list-cell="">
                      <ListAvatar name={r.name} id={r.id} />
                      <p>
                        <strong>{r.name}</strong>
                        <small>{r.operator_code}</small>
                      </p>
                    </div>
                  </td>
                  <td className="py-3 px-4 text-muted-foreground">{r.area}</td>
                  <td className="py-3 px-4 text-muted-foreground">
                    {r.last_entry ? formatDate(r.last_entry) : "—"}
                  </td>
                  <td className="py-3 px-4">
                    <BalanceCell balance={r.balance} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollableX>

        {list.pagination && list.pagination.total_pages > 0 && (
          <div className="px-4 pb-4">
            <PaginationBar
              page={list.pagination.page}
              totalPages={list.pagination.total_pages}
              total={list.pagination.total}
              onPage={list.setPage}
              perPage={list.perPage}
              onPerPage={list.setPerPage}
              loading={list.loading}
              itemLabel="customers"
            />
          </div>
        )}
      </div>

      <ExportDialog
        open={exportOpen}
        onOpenChange={setExportOpen}
        reportKey="list-customer-dues"
        title="Customer dues"
        filename={`customer-dues-${new Date().toISOString().slice(0, 10)}`}
        columns={exportColumns}
        rows={list.rows}
        fetchAll={list.fetchAll}
        totalRows={list.pagination?.total}
      />
    </RecordListPage>
  );
}

/**
 * A balance, said in words as well as in figures.
 *
 * "−₹1,200" and "₹1,200" differ by one character and mean opposite things, so
 * the direction is spelled out rather than left to a minus sign.
 */
function BalanceCell({ balance }: { balance: number }) {
  if (balance === 0) return <span className="text-muted-foreground">settled</span>;
  const theyOwe = balance > 0;
  return (
    <span className={cn("tabular-nums font-medium",
                        theyOwe ? "text-warning" : "text-success")}>
      {inr(Math.abs(balance))}
      <span className="block text-xs font-normal text-muted-foreground">
        {theyOwe ? "they owe us" : "we owe them"}
      </span>
    </span>
  );
}
