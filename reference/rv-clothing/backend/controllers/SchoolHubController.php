<?php
declare(strict_types=1);

/**
 * SC-01 School 360 and SC-02 Agreements (database/008_schools.sql).
 *
 *   GET /schools/{id}/overview     one call that fills the whole School 360 page: the agreement, orders, job cards,
 *                                  stock by location, deliveries, stall sales, students and advances, cut pieces
 *   /school-agreements             a school's promise for 3 months to 5 years: items, agreed rates, expected strength
 *   /school-agreements/{id}/plan   the pre-season plan: what the agreement needs vs stock and open job cards
 *
 * Nothing here moves stock. The overview only reads the other modules' tables; the plan only compares.
 *   • the period is 3 months to 5 years (a shorter or longer one is refused)
 *   • expected pieces = strength × (1 + buffer %) × sets per student, or the school's own estimate for an item
 *   • metres are never added to pieces: totals are given per unit
 *   • "use these rates as price rules" writes the agreed rate for the school channel in one transaction with an audit row
 */
class SchoolHubController
{
    private const SORTABLE = ['no' => 'a.agreement_no', 'school' => 's.name', 'start' => 'a.start_date', 'end' => 'a.end_date', 'strength' => 'a.expected_strength'];

    /** upcoming / active / expired come from the dates; cancelled is stored. */
    private const STATE_SQL = "CASE WHEN a.status = 'cancelled' THEN 'cancelled' WHEN a.end_date < CURDATE() THEN 'expired' WHEN a.start_date > CURDATE() THEN 'upcoming' ELSE 'active' END";

    // ── School 360 ──────────────────────────────────────────────────────────

    // GET /schools/{id}/overview?season=
    public function overview(Request $request): void
    {
        $id = (int)$request->param('id');
        $school = Database::fetch('SELECT s.*, p.name AS party_name FROM schools s LEFT JOIN parties p ON p.id = s.party_id WHERE s.id = ?', [$id]);
        if (!$school) throw AppException::notFound('School');

        $seasons = self::schoolSeasons($id, $school);
        $rawSeason = trim((string)$request->query('season', ''));
        $range = null;
        if ($rawSeason !== '') {
            if (strtolower($rawSeason) === 'all') {
                $season = 'all';
            } else {
                $norm = (string)ProductionPlans::normaliseSeason($rawSeason);
                $range = self::seasonRange($norm);
                if ($range === null) {
                    throw AppException::validation(['season' => 'Season must be like 2026-27 or "all"']);
                }
                $season = $norm;
            }
        } else {
            // Default: the latest in-force school job card's season, else the school master season, else "all".
            $inForce = Database::fetchAll(
                'SELECT p.season, p.id FROM school_production_plans p WHERE p.school_id = ? AND ' . ProductionPlans::IN_FORCE . ' ORDER BY p.id DESC',
                [$id]
            );
            $default = null;
            if ($inForce) {
                usort($inForce, static function (array $a, array $b): int {
                    $ya = (int)substr((string)$a['season'], 0, 4);
                    $yb = (int)substr((string)$b['season'], 0, 4);
                    return ($yb <=> $ya) ?: strcmp((string)$b['season'], (string)$a['season']) ?: ((int)$b['id'] <=> (int)$a['id']);
                });
                $candidate = trim((string)$inForce[0]['season']);
                if (self::seasonRange($candidate) !== null) $default = $candidate;
            }
            if ($default === null) {
                $master = trim((string)($school['season'] ?? ''));
                if ($master !== '' && self::seasonRange($master) !== null) $default = $master;
            }
            if ($default !== null) {
                $season = $default;
                $range = self::seasonRange($season);
            } else {
                $season = 'all';
            }
        }

        $user = $request->user;
        $scopedSeason = $season === 'all' ? null : $season;
        Response::success([
            'school'     => Cast::row($school, [], ['is_active'], ['party_id', 'version']),
            'season'     => $season,
            'seasons'    => $seasons,
            'agreement'  => $this->agreementSection($id, $range),
            'orders'     => $this->ordersSection($id, $range),
            'job_cards'  => $this->jobCardsSection($id, $user, $scopedSeason, $range),
            'stock'      => $this->stockSection($id, $user),
            'deliveries' => $this->deliveriesSection($id, $user, $range),
            'stalls'     => $this->stallsSection($id, $user, $range),
            'students'   => $this->studentsSection($id, $scopedSeason, $range),
            'cutting'    => $this->cuttingSection($id, $range),
            'production_plans' => $this->plansSection($id, $user, $scopedSeason),
            'financials' => $this->financialsSection($id, $school, $user, $range, $scopedSeason),
            'generated_at' => date('Y-m-d H:i:s'),
        ]);
    }

    /**
     * Date bounds [from, to] (1 April YYYY → 31 March YYYY+1) for a season label ("2028-29", "2028-2029", "28-29", or "2028").
     * Delegates to ProductionPlans::seasonRange() so plans and School 360 share one Apr–Mar period rule.
     */
    public static function seasonRange(string $season): ?array
    {
        return ProductionPlans::seasonRange($season);
    }

    private static function seasonYearOfDate(?string $date): ?int
    {
        if (!$date || !preg_match('/^(\d{4})-(\d{2})-\d{2}/', $date, $m)) return null;
        $y = (int)$m[1];
        return (int)$m[2] >= 4 ? $y : $y - 1;
    }

    private static function formatSeasonYear(int $startYear): string
    {
        return sprintf('%04d-%02d', $startYear, ($startYear + 1) % 100);
    }

    /** All seasons that have data for this school, newest first. */
    private static function schoolSeasons(int $schoolId, array $school): array
    {
        $set = [];
        $add = static function (?string $s) use (&$set): void {
            $s = (string)ProductionPlans::normaliseSeason($s);
            if ($s !== '' && self::seasonRange($s) !== null) $set[$s] = true;
        };
        $add($school['season'] ?? null);
        foreach (Database::fetchColumn("SELECT DISTINCT season FROM school_production_plans WHERE school_id = ? AND status <> 'cancelled'", [$schoolId]) as $s) {
            $add($s);
        }
        foreach (Database::fetchColumn('SELECT DISTINCT season FROM school_strength WHERE school_id = ?', [$schoolId]) as $s) {
            $add($s);
        }
        foreach (Database::fetchAll("SELECT start_date, end_date FROM school_agreements WHERE school_id = ? AND status <> 'cancelled'", [$schoolId]) as $a) {
            $y1 = self::seasonYearOfDate($a['start_date']);
            $y2 = self::seasonYearOfDate($a['end_date']);
            if ($y1 !== null && $y2 !== null && $y1 <= $y2 && ($y2 - $y1) <= 10) {
                for ($y = $y1; $y <= $y2; $y++) $add(self::formatSeasonYear($y));
            }
        }
        $dateQueries = [
            'SELECT DISTINCT order_date AS d FROM sales_orders WHERE school_id = ?',
            "SELECT DISTINCT w.start_date AS d FROM work_orders w LEFT JOIN school_production_plans spp ON spp.id = w.plan_id LEFT JOIN production_batches pb ON pb.id = w.batch_id WHERE w.school_id = ? AND w.status <> 'cancelled' AND spp.id IS NULL AND NULLIF(pb.season, '') IS NULL",
            "SELECT DISTINCT COALESCE(dispatch_date, DATE(packed_at), DATE(created_at)) AS d FROM dispatches WHERE school_id = ? AND status <> 'cancelled'",
            "SELECT DISTINCT cut_date AS d FROM cut_orders WHERE school_id = ? AND status = 'posted'",
            'SELECT DISTINCT open_date AS d FROM stall_events WHERE school_id = ?',
        ];
        foreach ($dateQueries as $sql) {
            foreach (Database::fetchColumn($sql, [$schoolId]) as $d) {
                $y = self::seasonYearOfDate($d);
                if ($y !== null) $add(self::formatSeasonYear($y));
            }
        }
        $list = array_keys($set);
        usort($list, static function (string $a, string $b): int {
            $ya = (int)substr($a, 0, 4);
            $yb = (int)substr($b, 0, 4);
            return ($yb <=> $ya) ?: strcmp($b, $a);
        });
        return $list;
    }

    /** The agreement covering the period (else in force as today), then upcoming, then latest that ended. */
    private function agreementSection(int $schoolId, ?array $range = null): array
    {
        $rows = Database::fetchAll(
            'SELECT a.id, a.agreement_no, a.start_date, a.end_date, a.expected_strength, a.buffer_pct, a.sets_per_student, a.notes, ' . self::STATE_SQL . ' AS state,
                    DATEDIFF(a.end_date, CURDATE()) AS days_left, DATEDIFF(a.start_date, CURDATE()) AS days_to_start,
                    (SELECT COUNT(*) FROM school_agreement_lines l WHERE l.agreement_id = a.id) AS lines_count
               FROM school_agreements a WHERE a.school_id = ? ORDER BY a.start_date DESC, a.id DESC', [$schoolId]);
        $rows = Cast::rows($rows, ['buffer_pct', 'sets_per_student'], [], ['expected_strength', 'days_left', 'days_to_start', 'lines_count', 'id']);
        if ($range !== null) {
            $covering = array_values(array_filter($rows, fn($r) => $r['start_date'] <= $range[1] && $r['end_date'] >= $range[0]));
            $liveCovering = array_values(array_filter($covering, fn($r) => $r['state'] !== 'cancelled'));
            if ($liveCovering) $rows = $covering;
        }
        $counts = ['active' => 0, 'upcoming' => 0, 'expired' => 0, 'cancelled' => 0];
        foreach ($rows as $r) $counts[$r['state']]++;
        $pick = fn(string $state) => array_values(array_filter($rows, fn($r) => $r['state'] === $state));
        $active = $pick('active');
        $upcoming = $pick('upcoming');
        $expired = $pick('expired');
        // Several can run at once (a hostel agreement beside the uniform one): show the one that ends last.
        usort($active, fn($a, $b) => strcmp($b['end_date'], $a['end_date']));
        usort($upcoming, fn($a, $b) => strcmp($a['start_date'], $b['start_date']));
        $strengthRows = $active ?: ($range !== null ? $upcoming : []);
        return [
            'current'  => $active[0] ?? null,
            'next'     => $upcoming[0] ?? null,
            'last'     => $expired[0] ?? null,
            'counts'   => $counts,
            'expected_strength' => array_sum(array_map(fn($r) => $r['expected_strength'], $strengthRows)),
        ];
    }

    private function ordersSection(int $schoolId, ?array $range = null): array
    {
        $p = [$schoolId];
        $dateWhere = '';
        if ($range !== null) {
            $dateWhere = ' AND so.order_date BETWEEN ? AND ?';
            array_push($p, $range[0], $range[1]);
        }
        $counts = Cast::counts("SELECT so.status AS k, COUNT(*) AS c FROM sales_orders so WHERE so.school_id = ?$dateWhere GROUP BY so.status", $p);
        $qty = Database::fetchAll(
            "SELECT i.uom, SUM(sl.qty) AS ordered, SUM(sl.dispatched_qty) AS dispatched
               FROM sales_order_lines sl JOIN sales_orders so ON so.id = sl.so_id JOIN item_variants v ON v.id = sl.variant_id JOIN items i ON i.id = v.item_id
              WHERE so.school_id = ?$dateWhere AND so.status NOT IN ('draft','cancelled') GROUP BY i.uom ORDER BY i.uom", $p);
        $recent = Database::fetchAll(
            "SELECT so.id, so.so_no, so.status, so.order_date, so.required_date, so.total,
                    (SELECT COALESCE(SUM(sl.qty),0) FROM sales_order_lines sl WHERE sl.so_id = so.id) AS ordered,
                    (SELECT COALESCE(SUM(sl.dispatched_qty),0) FROM sales_order_lines sl WHERE sl.so_id = so.id) AS dispatched,
                    (so.required_date < CURDATE() AND so.status IN ('confirmed','to_produce','ready','part_dispatched')) AS late
               FROM sales_orders so WHERE so.school_id = ?$dateWhere ORDER BY so.id DESC LIMIT 6", $p);
        $open = (float)Database::value("SELECT COALESCE(SUM(so.total),0) FROM sales_orders so WHERE so.school_id = ?$dateWhere AND so.status IN ('confirmed','to_produce','ready','part_dispatched')", $p);
        return [
            'counts'     => $counts,
            'total'      => array_sum($counts),
            'open'       => ($counts['confirmed'] ?? 0) + ($counts['to_produce'] ?? 0) + ($counts['ready'] ?? 0) + ($counts['part_dispatched'] ?? 0),
            'open_value' => $open,
            'quantities' => Cast::rows($qty, ['ordered', 'dispatched']),
            'recent'     => Cast::rows($recent, ['total', 'ordered', 'dispatched'], ['late'], ['id']),
        ];
    }

    /** The school's School Job Cards (production plans) for the season, with how much each has made through its Work Cards. */
    private function plansSection(int $schoolId, ?array $user, ?string $season): array
    {
        if (!Permission::can($user, 'production.view') && !Permission::can($user, 'production.plan')) return ['rows' => [], 'hidden' => true];
        $p = [$schoolId];
        $seasonSql = '';
        if ($season !== null) { $seasonSql = ' AND p.season = ?'; $p[] = $season; }
        $rows = Database::fetchAll(
            "SELECT p.id, p.plan_no, p.title, p.season, p.status, p.revision,
                    (SELECT COUNT(*) FROM work_orders w WHERE w.plan_id = p.id AND w.status <> 'cancelled') AS cards,
                    (SELECT COUNT(*) FROM work_orders w WHERE w.plan_id = p.id AND w.status NOT IN ('cancelled','completed','closed')) AS open_cards,
                    (SELECT COALESCE(SUM(wl.planned_qty), 0) FROM work_orders w JOIN work_order_lines wl ON wl.wo_id = w.id WHERE w.plan_id = p.id AND w.status <> 'cancelled') AS pieces_planned,
                    (SELECT COALESCE(SUM(wl.good_qty), 0) FROM work_orders w JOIN work_order_lines wl ON wl.wo_id = w.id WHERE w.plan_id = p.id AND w.status <> 'cancelled') AS pieces_made
               FROM school_production_plans p WHERE p.school_id = ? AND p.status <> 'cancelled'$seasonSql ORDER BY p.season DESC, p.id DESC LIMIT 12", $p);
        return ['rows' => Cast::rows($rows, ['pieces_planned', 'pieces_made'], [], ['id', 'revision', 'cards', 'open_cards']), 'hidden' => false];
    }

    /**
     * Money for the school in the period: invoiced to it, returned or credited, sold at the counter and stalls, what it still owes, what making
     * its pieces cost and the margin. Shown only to logins that may see accounts (and costs); a location-limited login sees only its locations' sales.
     */
    private function financialsSection(int $schoolId, array $school, ?array $user, ?array $range, ?string $season = null): array
    {
        $accounts = Permission::can($user, 'accounts.view');
        $costing = Permission::can($user, 'costing.view');
        if (!$accounts && !$costing) return ['hidden' => true];
        $out = ['hidden' => false, 'accounts' => $accounts, 'costing' => $costing];
        [$from, $to] = $range ?? ['2000-01-01', '2999-12-31'];
        $p = SchoolProfit::between($from, $to, $schoolId, $user)[$schoolId] ?? ['counter' => 0.0, 'orders' => 0.0, 'returns' => 0.0, 'net' => 0.0, 'taxable' => 0.0, 'cost' => 0.0, 'no_cost' => 0.0, 'expenses' => 0.0, 'margin' => 0.0];
        if ($accounts) {
            $due = 0.0;
            if (!empty($school['party_id'])) {
                $dp = [(int)$school['party_id']];
                $due = (float)Database::value("SELECT COALESCE(SUM(i.total - i.paid), 0) FROM invoices i WHERE i.party_id = ? AND i.status IN ('unpaid','part_paid')" . Scope::sql($user, 'i.location_id', $dp), $dp);
            }
            $out += ['invoiced' => $p['orders'], 'credited' => $p['returns'], 'counter_sales' => $p['counter'], 'revenue' => $p['net'], 'net_before_tax' => $p['taxable'], 'receivable' => round($due, 2), 'expenses' => $p['expenses']];
        }
        if ($costing) {
            // Making cost belongs to the season of the School Job Card, whenever the pieces were made.
            $cp = [$schoolId];
            $seasonSql = '';
            if ($season !== null && $range !== null) {
                $seasonSql = " AND (COALESCE(spp.season, NULLIF(pb.season, '')) = ? OR (COALESCE(spp.season, NULLIF(pb.season, '')) IS NULL AND w.start_date BETWEEN ? AND ?))";
                array_push($cp, $season, $from, $to);
            }
            $ids = Database::fetchColumn("SELECT w.id FROM work_orders w LEFT JOIN school_production_plans spp ON spp.id = w.plan_id LEFT JOIN production_batches pb ON pb.id = w.batch_id
                WHERE w.school_id = ? AND w.status <> 'cancelled'$seasonSql" . Scope::sqlEither($user, 'w.unit_location_id', 'w.receipt_location_id', $cp) . ' ORDER BY w.id DESC LIMIT 300', $cp);
            $out += ['production_cost' => SchoolProfit::making($ids), 'cards_costed' => count($ids), 'cost_of_sales' => $p['cost'], 'qty_without_cost' => $p['no_cost']];
        }
        if ($accounts && $costing) $out['margin'] = $p['margin'];
        return $out;
    }

    private function jobCardsSection(int $schoolId, ?array $user, ?string $season = null, ?array $range = null): array
    {
        $p = [$schoolId];
        $scope = Scope::sql($user, 'w.unit_location_id', $p);
        $join = ' LEFT JOIN school_production_plans spp ON spp.id = w.plan_id LEFT JOIN production_batches pb ON pb.id = w.batch_id';
        $seasonSql = '';
        if ($season !== null && $range !== null) {
            $seasonSql = " AND (COALESCE(spp.season, NULLIF(pb.season, '')) = ? OR (COALESCE(spp.season, NULLIF(pb.season, '')) IS NULL AND w.start_date BETWEEN ? AND ?))";
            array_push($p, $season, $range[0], $range[1]);
        }
        $live = " AND w.status <> 'cancelled'" . $scope . $seasonSql;
        $stages = Cast::counts("SELECT COALESCE(w.current_stage, 'none') AS k, COUNT(*) AS c FROM work_orders w$join WHERE w.school_id = ? $live GROUP BY k", $p);
        $overdue = (int)Database::value("SELECT COUNT(*) FROM work_orders w$join WHERE w.school_id = ? $live AND w.expected_return_date < CURDATE() AND w.status NOT IN ('completed','closed')", $p);
        $open = (int)Database::value("SELECT COUNT(*) FROM work_orders w$join WHERE w.school_id = ? $live AND w.status NOT IN ('completed','closed')", $p);
        $pcs = Database::fetch(
            "SELECT COALESCE(SUM(wl.planned_qty),0) AS planned, COALESCE(SUM(wl.good_qty),0) AS good
               FROM work_orders w$join JOIN work_order_lines wl ON wl.wo_id = w.id WHERE w.school_id = ? $live", $p);
        $recent = Database::fetchAll(
            "SELECT w.id, w.wo_no, w.status, w.current_stage, w.expected_return_date, w.due_date, ul.name AS unit_name, i.name AS item_name,
                    (SELECT COALESCE(SUM(planned_qty),0) FROM work_order_lines WHERE wo_id = w.id) AS planned,
                    (SELECT COALESCE(SUM(good_qty),0) FROM work_order_lines WHERE wo_id = w.id) AS good,
                    (w.expected_return_date < CURDATE() AND w.status NOT IN ('completed','closed')) AS overdue
               FROM work_orders w$join JOIN locations ul ON ul.id = w.unit_location_id JOIN items i ON i.id = w.output_item_id
              WHERE w.school_id = ? $live ORDER BY overdue DESC, w.id DESC LIMIT 8", $p);
        return [
            'stages'  => $stages,
            'open'    => $open,
            'overdue' => $overdue,
            'planned' => (float)$pcs['planned'],
            'received' => (float)$pcs['good'],
            'recent'  => Cast::rows($recent, ['planned', 'good'], ['overdue'], ['id']),
        ];
    }

    /** The school's items by where they are: warehouse, shops, stalls, units. One unit per row, never added across units. */
    private function stockSection(int $schoolId, ?array $user): array
    {
        $ids = self::schoolItemIds($schoolId);
        if (!$ids) return ['items' => [], 'totals' => [], 'locations' => []];
        $ph = Database::placeholders($ids);
        $p = [];
        $scope = Scope::sql($user, 'b.location_id', $p);
        $items = Database::fetchAll(
            "SELECT i.id AS item_id, i.name, i.sku, i.uom, i.item_type,
                    COALESCE(SUM(t.warehouse),0) AS warehouse, COALESCE(SUM(t.shop),0) AS shop, COALESCE(SUM(t.stall),0) AS stall, COALESCE(SUM(t.unit),0) AS unit,
                    COALESCE(SUM(t.other),0) AS other, COALESCE(SUM(t.transit),0) AS in_transit
               FROM items i
               LEFT JOIN (SELECT v.item_id, b.variant_id, b.location_id,
                                 IF(l.type = 'warehouse', GREATEST(SUM(b.on_hand) - SUM(b.reserved), 0), 0) AS warehouse,
                                 IF(l.type = 'shop', GREATEST(SUM(b.on_hand) - SUM(b.reserved), 0), 0) AS shop,
                                 IF(l.type = 'stall', GREATEST(SUM(b.on_hand) - SUM(b.reserved), 0), 0) AS stall,
                                 IF(l.type = 'unit', GREATEST(SUM(b.on_hand) - SUM(b.reserved), 0), 0) AS unit,
                                 IF(l.type NOT IN ('warehouse','shop','stall','unit'), GREATEST(SUM(b.on_hand) - SUM(b.reserved), 0), 0) AS other,
                                 SUM(b.in_transit) AS transit
                            FROM stock_balances b JOIN item_variants v ON v.id = b.variant_id JOIN locations l ON l.id = b.location_id AND l.tracks_stock = 1
                           WHERE v.item_id IN ($ph) $scope GROUP BY b.variant_id, b.location_id, l.type, v.item_id) t ON t.item_id = i.id
              WHERE i.id IN ($ph) AND i.is_active = 1 GROUP BY i.id ORDER BY i.item_type, i.name", array_merge($ids, $p, $ids));
        $items = Cast::rows($items, ['warehouse', 'shop', 'stall', 'unit', 'other', 'in_transit'], [], ['item_id']);
        $totals = [];
        foreach ($items as &$it) {
            $it['total'] = round($it['warehouse'] + $it['shop'] + $it['stall'] + $it['unit'] + $it['other'], 3);
            $t = &$totals[$it['uom']];
            $t ??= ['uom' => $it['uom'], 'warehouse' => 0.0, 'shop' => 0.0, 'stall' => 0.0, 'unit' => 0.0, 'other' => 0.0, 'in_transit' => 0.0, 'total' => 0.0];
            foreach (['warehouse', 'shop', 'stall', 'unit', 'other', 'in_transit', 'total'] as $k) $t[$k] = round($t[$k] + $it[$k], 3);
            unset($t);
        }
        unset($it);
        $p2 = [];
        $scope2 = Scope::sql($user, 'b.location_id', $p2);
        $locs = Database::fetchAll(
            "SELECT l.id AS location_id, l.name, l.type, i.uom, SUM(b.on_hand - b.reserved) AS available
               FROM stock_balances b JOIN item_variants v ON v.id = b.variant_id JOIN items i ON i.id = v.item_id JOIN locations l ON l.id = b.location_id AND l.tracks_stock = 1
              WHERE v.item_id IN ($ph) $scope2 GROUP BY l.id, l.name, l.type, i.uom HAVING available <> 0 ORDER BY FIELD(l.type,'warehouse','shop','stall','unit','school','online'), l.name", array_merge($ids, $p2));
        return ['items' => $items, 'totals' => array_values($totals), 'locations' => Cast::rows($locs, ['available'], [], ['location_id'])];
    }

    private function deliveriesSection(int $schoolId, ?array $user, ?array $range = null): array
    {
        $p = [$schoolId];
        $scope = Scope::sql($user, 'd.location_id', $p);
        $dateWhere = '';
        if ($range !== null) {
            $dateWhere = ' AND COALESCE(d.dispatch_date, DATE(d.packed_at), DATE(d.created_at)) BETWEEN ? AND ?';
            array_push($p, $range[0], $range[1]);
        }
        $status = Cast::counts("SELECT d.status AS k, COUNT(*) AS c FROM dispatches d WHERE d.school_id = ? $scope$dateWhere GROUP BY d.status", $p);
        $check = Cast::counts("SELECT d.check_status AS k, COUNT(*) AS c FROM dispatches d WHERE d.school_id = ? AND d.status <> 'cancelled' $scope$dateWhere GROUP BY d.check_status", $p);
        $barcode = Cast::counts("SELECT d.barcode_status AS k, COUNT(*) AS c FROM dispatches d WHERE d.school_id = ? AND d.status <> 'cancelled' $scope$dateWhere GROUP BY d.barcode_status", $p);
        $recent = Database::fetchAll(
            "SELECT d.id, d.dispatch_no, d.status, d.check_status, d.barcode_status, d.dispatch_date, d.delivered_at, d.checked_by_name, l.name AS from_name,
                    (SELECT COALESCE(SUM(qty),0) FROM dispatch_lines WHERE dispatch_id = d.id) AS qty,
                    (SELECT COALESCE(SUM(short_qty),0) FROM dispatch_lines WHERE dispatch_id = d.id) AS short_qty
               FROM dispatches d JOIN locations l ON l.id = d.location_id WHERE d.school_id = ? $scope$dateWhere ORDER BY d.id DESC LIMIT 6", $p);
        return [
            'status' => $status, 'check' => $check, 'barcode' => $barcode,
            'awaiting_check' => (int)Database::value("SELECT COUNT(*) FROM dispatches d WHERE d.school_id = ? AND d.status = 'delivered' AND d.check_status = 'not_checked' $scope$dateWhere", $p),
            'recent' => Cast::rows($recent, ['qty', 'short_qty'], [], ['id']),
        ];
    }

    /** Sales at this school's stalls (and any counter bill made for the school), by day: cash, UPI, advance. */
    private function stallsSection(int $schoolId, ?array $user, ?array $range = null): array
    {
        $school = PosSchool::SCHOOL;
        $eventJoin = PosSchool::eventJoin();
        $net = ReportController::posLineNetExpr();
        $share = 'CASE WHEN pl.id IS NULL THEN 1 WHEN b.subtotal > 0 THEN pl.line_total / b.subtotal ELSE 0 END';
        $p = [$schoolId];
        $scope = Scope::sql($user, 'b.location_id', $p);
        $billDateSql = ' AND b.billed_at >= CURDATE() - INTERVAL 30 DAY';
        if ($range !== null) {
            $billDateSql = ' AND DATE(b.billed_at) BETWEEN ? AND ?';
            array_push($p, $range[0], $range[1]);
        }
        $days = Database::fetchAll(
            "SELECT DATE(b.billed_at) AS day, COUNT(DISTINCT b.id) AS bills, ROUND(SUM(IF(pl.id IS NULL, b.net_amount, $net)), 2) AS net,
                    ROUND(SUM(b.cash_amount * $share), 2) AS cash, ROUND(SUM(b.upi_amount * $share), 2) AS upi,
                    ROUND(SUM(b.advance_amount * $share), 2) AS advance
               FROM pos_bills b LEFT JOIN pos_bill_lines pl ON pl.bill_id = b.id LEFT JOIN item_variants v ON v.id = pl.variant_id
               LEFT JOIN items it ON it.id = v.item_id $eventJoin
              WHERE $school = ? AND b.status <> 'void'$scope$billDateSql GROUP BY DATE(b.billed_at) ORDER BY day DESC", $p);
        $days = Cast::rows($days, ['net', 'cash', 'upi', 'advance'], [], ['bills']);
        $totals = ['bills' => 0, 'net' => 0.0, 'cash' => 0.0, 'upi' => 0.0, 'advance' => 0.0];
        foreach ($days as $d) foreach ($totals as $k => $_) $totals[$k] += $d[$k];
        $today = date('Y-m-d');
        $todayRow = null;
        foreach ($days as $d) if ($d['day'] === $today) $todayRow = $d;
        $ep = [$schoolId];
        $escope = Scope::sql($user, 'e.location_id', $ep);
        $eventDateSql = '';
        if ($range !== null) {
            $eventDateSql = ' AND e.open_date <= ? AND COALESCE(e.close_date, e.open_date) >= ?';
            array_push($ep, $range[1], $range[0]);
        }
        $events = Database::fetchAll(
            "SELECT e.id, e.event_no, e.status, e.open_date, e.close_date, l.name AS location_name FROM stall_events e JOIN locations l ON l.id = e.location_id
              WHERE e.school_id = ?$escope$eventDateSql ORDER BY FIELD(e.status,'open','closing','planned','closed'), e.open_date DESC LIMIT 5", $ep);
        return [
            'days' => $days, 'totals' => $totals, 'today' => $todayRow,
            'events' => Cast::rows($events, [], [], ['id']),
        ];
    }

    private function studentsSection(int $schoolId, ?string $season = null, ?array $range = null): array
    {
        if ($season !== null && $range !== null) {
            $count = Database::fetch(
                "SELECT COUNT(*) AS total, COALESCE(SUM(is_active = 1),0) AS active
                   FROM students WHERE school_id = ? AND (class_season = ? OR (class_season IS NULL AND DATE(created_at) BETWEEN ? AND ?))",
                [$schoolId, $season, $range[0], $range[1]]
            );
            $adv = Database::fetch(
                "SELECT COALESCE(SUM(IF(a.kind = 'deposit', a.amount, 0)),0) AS deposits,
                        COALESCE(SUM(IF(a.kind = 'applied', a.amount, 0)),0) AS applied,
                        COALESCE(SUM(IF(a.kind = 'refund', a.amount, 0)),0) AS refunded
                   FROM student_advances a JOIN students s ON s.id = a.student_id
                  WHERE s.school_id = ? AND DATE(a.created_at) BETWEEN ? AND ?",
                [$schoolId, $range[0], $range[1]]
            );
            $withBalance = (int)Database::value(
                "SELECT COUNT(*) FROM (SELECT a.student_id FROM student_advances a JOIN students s ON s.id = a.student_id
                                        WHERE s.school_id = ? AND DATE(a.created_at) BETWEEN ? AND ?
                                        GROUP BY a.student_id HAVING SUM(IF(a.kind = 'deposit', a.amount, -a.amount)) > 0.004) t",
                [$schoolId, $range[0], $range[1]]
            );
            $str = Database::fetch(
                "SELECT COALESCE(SUM(students),0) AS total,
                        COALESCE(SUM(IF(gender = 'boys', students, 0)),0) AS boys,
                        COALESCE(SUM(IF(gender = 'girls', students, 0)),0) AS girls,
                        COUNT(DISTINCT class_label) AS classes
                   FROM school_strength WHERE school_id = ? AND season = ?",
                [$schoolId, $season]
            );
            $strength = ['total' => (int)$str['total'], 'boys' => (int)$str['boys'], 'girls' => (int)$str['girls'], 'classes' => (int)$str['classes']];
        } else {
            $count = Database::fetch('SELECT COUNT(*) AS total, COALESCE(SUM(is_active = 1),0) AS active FROM students WHERE school_id = ?', [$schoolId]);
            $adv = Database::fetch(
                "SELECT COALESCE(SUM(IF(a.kind = 'deposit', a.amount, 0)),0) AS deposits, COALESCE(SUM(IF(a.kind = 'applied', a.amount, 0)),0) AS applied,
                        COALESCE(SUM(IF(a.kind = 'refund', a.amount, 0)),0) AS refunded
                   FROM student_advances a JOIN students s ON s.id = a.student_id WHERE s.school_id = ?", [$schoolId]);
            $withBalance = (int)Database::value(
                "SELECT COUNT(*) FROM (SELECT a.student_id FROM student_advances a JOIN students s ON s.id = a.student_id WHERE s.school_id = ?
                                        GROUP BY a.student_id HAVING SUM(IF(a.kind = 'deposit', a.amount, -a.amount)) > 0.004) t", [$schoolId]);
            $strength = null;
        }
        $balance = round((float)$adv['deposits'] - (float)$adv['applied'] - (float)$adv['refunded'], 2);
        return [
            'total' => (int)$count['total'], 'active' => (int)$count['active'], 'with_balance' => $withBalance,
            'deposits' => (float)$adv['deposits'], 'applied' => (float)$adv['applied'], 'refunded' => (float)$adv['refunded'], 'balance' => $balance,
            'strength' => $strength,
        ];
    }

    private function cuttingSection(int $schoolId, ?array $range = null): array
    {
        $p = [$schoolId];
        $dateWhere = '';
        if ($range !== null) {
            $dateWhere = ' AND cut_date BETWEEN ? AND ?';
            array_push($p, $range[0], $range[1]);
        }
        $c = Database::fetch(
            "SELECT COUNT(*) AS orders, COALESCE(SUM(pieces_sets),0) AS sets, COALESCE(SUM(metres_before),0) AS metres, COALESCE(SUM(metres_wastage),0) AS wastage, MAX(cut_date) AS last_cut
               FROM cut_orders WHERE school_id = ? AND status = 'posted'$dateWhere", $p);
        return ['orders' => (int)$c['orders'], 'sets' => (float)$c['sets'], 'metres' => (float)$c['metres'], 'wastage_m' => (float)$c['wastage'], 'last_cut' => $c['last_cut'],
                'wastage_pct' => (float)$c['metres'] > 0 ? round((float)$c['wastage'] * 100 / (float)$c['metres'], 1) : null];
    }

    /** The items that belong to a school: made for it (items.school_id) or linked to it (school_items). */
    public static function schoolItemIds(int $schoolId): array
    {
        return array_map('intval', Database::fetchColumn(
            'SELECT id FROM items WHERE school_id = ? UNION SELECT item_id FROM school_items WHERE school_id = ? AND is_active = 1', [$schoolId, $schoolId]
        ));
    }

    // ── Agreements ──────────────────────────────────────────────────────────

    // GET /school-agreements?status=active|upcoming|expired|cancelled&school_id=&search=
    public function agreements(Request $request): void
    {
        $where = ' WHERE 1 = 1';
        $params = [];
        $status = (string)$request->query('status', '');
        if (in_array($status, ['active', 'upcoming', 'expired', 'cancelled'], true)) { $where .= ' AND ' . self::STATE_SQL . ' = ?'; $params[] = $status; }
        if ($sid = (int)$request->query('school_id', 0)) { $where .= ' AND a.school_id = ?'; $params[] = $sid; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (a.agreement_no LIKE ? OR s.name LIKE ? OR a.notes LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%"); }
        [$rows, $pg] = ListQuery::run($request,
            'a.*, s.name AS school_name, s.code AS school_code, p.name AS party_name, ' . self::STATE_SQL . ' AS state,
             DATEDIFF(a.end_date, CURDATE()) AS days_left, DATEDIFF(a.start_date, CURDATE()) AS days_to_start,
             (SELECT COUNT(*) FROM school_agreement_lines l WHERE l.agreement_id = a.id) AS lines_count,
             (SELECT COALESCE(SUM(l.rate * l.est_qty), 0) FROM school_agreement_lines l WHERE l.agreement_id = a.id AND l.est_qty IS NOT NULL) AS est_value',
            'FROM school_agreements a JOIN schools s ON s.id = a.school_id LEFT JOIN parties p ON p.id = a.party_id' . $where,
            $params, self::SORTABLE, 'start', 'desc');
        $c = Cast::counts('SELECT ' . self::STATE_SQL . ' AS k, COUNT(*) AS c FROM school_agreements a GROUP BY k', []);
        Response::paginated(Cast::rows($rows, ['buffer_pct', 'sets_per_student', 'est_value'], [], ['school_id', 'party_id', 'expected_strength', 'days_left', 'days_to_start', 'lines_count', 'version', 'renewed_from_id']), $pg, 200, [
            'summary' => ['counts' => ['all' => array_sum($c)] + $c],
        ]);
    }

    // GET /school-agreements/{id}
    public function showAgreement(Request $request): void
    {
        Response::success(self::loadAgreement((int)$request->param('id')));
    }

    public static function loadAgreement(int $id): array
    {
        $a = Database::fetch(
            'SELECT a.*, s.name AS school_name, s.code AS school_code, p.name AS party_name, ' . self::STATE_SQL . ' AS state,
                    DATEDIFF(a.end_date, CURDATE()) AS days_left, DATEDIFF(a.start_date, CURDATE()) AS days_to_start,
                    ru.agreement_no AS renewed_from_no, nx.id AS renewed_to_id, nx.agreement_no AS renewed_to_no, cu.name AS cancelled_by_name
               FROM school_agreements a JOIN schools s ON s.id = a.school_id LEFT JOIN parties p ON p.id = a.party_id
               LEFT JOIN school_agreements ru ON ru.id = a.renewed_from_id LEFT JOIN school_agreements nx ON nx.renewed_from_id = a.id AND nx.status = \'active\'
               LEFT JOIN users cu ON cu.user_id = a.cancelled_by WHERE a.id = ?', [$id]);
        if (!$a) throw AppException::notFound('Agreement');
        $a = Cast::row($a, ['buffer_pct', 'sets_per_student'], [], ['school_id', 'party_id', 'expected_strength', 'days_left', 'days_to_start', 'version', 'renewed_from_id', 'renewed_to_id']);
        $a['lines'] = Cast::rows(Database::fetchAll(
            'SELECT l.id, l.item_id, l.size, l.rate, l.est_qty, l.price_rule_id, i.sku, i.name AS item_name, i.uom, i.item_type, i.base_rate,
                    pr.rate AS rule_rate, pr.is_active AS rule_active, pr.valid_from AS rule_from, pr.valid_to AS rule_to
               FROM school_agreement_lines l JOIN items i ON i.id = l.item_id LEFT JOIN price_rules pr ON pr.id = l.price_rule_id
              WHERE l.agreement_id = ? ORDER BY i.name, l.size = \'\' DESC, l.size', [$id]
        ), ['rate', 'est_qty', 'base_rate', 'rule_rate'], ['rule_active'], ['item_id', 'price_rule_id']);
        // The contract value as far as the school's own estimates go (rate × estimated quantity); lines without an estimate are counted apart.
        $a['est_value'] = round(array_sum(array_map(fn($l) => $l['est_qty'] !== null ? $l['rate'] * $l['est_qty'] : 0.0, $a['lines'])), 2);
        $a['lines_without_estimate'] = count(array_filter($a['lines'], fn($l) => $l['est_qty'] === null));
        return $a;
    }

    /** Reads and checks the body of a create / update. */
    private function readAgreement(Request $request): array
    {
        $in = new Input($request->body());
        $d = [
            'school_id'         => $in->int('school_id', true, 1, PHP_INT_MAX, 'School'),
            'party_id'          => $in->int('party_id', false, 1),
            'start_date'        => $in->date('start_date', true, 'Start date'),
            'end_date'          => $in->date('end_date', true, 'End date'),
            'expected_strength' => $in->int('expected_strength', false, 0, 100000, 'Expected strength') ?? 0,
            'buffer_pct'        => $in->num('buffer_pct', false, 0, 200, 'Buffer %') ?? 0.0,
            'sets_per_student'  => $in->num('sets_per_student', false, 0.1, 20, 'Sets per student') ?? 1.0,
            'notes'             => $in->str('notes', false, 255),
            'terms'             => $in->str('terms', false, 5000),
        ];
        $rows = $in->rows('lines', true, 100, 'item');
        $lines = [];
        foreach ($rows as $i => $r) {
            $li = new Input($r);
            $lines[] = [
                'item_id' => $li->int('item_id', true, 1, PHP_INT_MAX, 'Item'),
                'rate'    => $li->money('rate', true, false, 9999999.99, 'Agreed rate'),
                'est_qty' => $li->num('est_qty', false, 0.001, 99999999, 'Estimate'),
                'size'    => trim((string)($li->str('size', false, 20, 'Size') ?? '')),
            ];
            $in->absorb($li, "lines.$i");
        }
        $confirm = $in->bool('confirm_overlap') || $in->bool('confirm_duplicate');
        $in->done();
        if ($d['start_date'] && $d['end_date']) {
            $err = self::periodError($d['start_date'], $d['end_date']);
            if ($err) throw AppException::validation(['end_date' => $err]);
        }
        $seen = [];
        foreach ($lines as $l) {
            $key = $l['item_id'] . '|' . $l['size'];
            if (isset($seen[$key])) throw AppException::validation(['lines' => $l['size'] === '' ? 'An item is listed twice' : 'Size ' . $l['size'] . ' of an item is listed twice']);
            $seen[$key] = true;
            if ($l['size'] !== '' && !Database::value('SELECT 1 FROM item_variants WHERE item_id = ? AND size = ?', [$l['item_id'], $l['size']])) {
                throw AppException::validation(['lines' => 'Size ' . $l['size'] . ' is not a size of that item']);
            }
            $item = Database::fetch('SELECT name, item_type, is_active FROM items WHERE id = ?', [$l['item_id']]);
            if (!$item) throw AppException::validation(['lines' => 'An item was not found']);
            if ($item['item_type'] === 'fabric') throw AppException::validation(['lines' => $item['name'] . ' is fabric — an agreement lists what the school buys: uniforms, kits or essentials']);
        }
        if (!Database::value('SELECT 1 FROM schools WHERE id = ?', [$d['school_id']])) throw AppException::validation(['school_id' => 'School not found']);
        if ($d['party_id'] && !Database::value('SELECT 1 FROM parties WHERE id = ?', [$d['party_id']])) throw AppException::validation(['party_id' => 'Contact not found']);
        return [$d, $lines, $confirm];
    }

    /** A message when the period is shorter than 3 months or longer than 5 years, else null. */
    public static function periodError(string $start, string $end): ?string
    {
        if ($end < $start) return 'End date is before the start date';
        $minEnd = self::addMonths($start, 3);
        $maxEnd = self::addMonths($start, 60);
        if ($end < $minEnd) return 'An agreement runs at least 3 months (the earliest end is ' . $minEnd . ')';
        if ($end > $maxEnd) return 'An agreement runs at most 5 years (the latest end is ' . $maxEnd . ')';
        return null;
    }

    /** The last day of an N-month period that starts on $start: 1 Jun + 3 months → 31 Aug. Month ends are clamped (31 Nov does not exist). */
    public static function addMonths(string $start, int $months): string
    {
        $s = new DateTimeImmutable($start);
        $y = (int)$s->format('Y');
        $m = (int)$s->format('n') + $months;
        $y += intdiv($m - 1, 12);
        $m = (($m - 1) % 12) + 1;
        $d = min((int)$s->format('j'), (int)(new DateTimeImmutable(sprintf('%04d-%02d-01', $y, $m)))->format('t'));
        return (new DateTimeImmutable(sprintf('%04d-%02d-%02d', $y, $m, $d)))->modify('-1 day')->format('Y-m-d');
    }


    /** Audit::diff that reads "420.00" and 420 as the same number (decimal columns come back as text). */
    private static function changed(array $before, array $after): array
    {
        $old = [];
        $new = [];
        foreach ($after as $k => $v) {
            $prev = $before[$k] ?? null;
            $same = is_numeric($prev) && is_numeric($v) ? abs((float)$prev - (float)$v) < 0.0005 : (string)$prev === (string)$v;
            if (!$same) { $old[$k] = $prev; $new[$k] = $v; }
        }
        return [$old, $new];
    }

    /** Another live agreement for the school covering these dates: a warning, not a refusal (a hostel and a uniform agreement may overlap). */
    private function overlapWarning(array $d, ?int $exceptId): void
    {
        $o = Database::fetch(
            "SELECT agreement_no, start_date, end_date FROM school_agreements WHERE school_id = ? AND status = 'active' AND id <> ? AND start_date <= ? AND end_date >= ? LIMIT 1",
            [$d['school_id'], $exceptId ?? 0, $d['end_date'], $d['start_date']]);
        if ($o) {
            throw new AppException("{$o['agreement_no']} already covers this school from {$o['start_date']} to {$o['end_date']}. Continue only if this one is for different items.", 409, 'duplicate_warning');
        }
    }

    // POST /school-agreements  (Idempotency-Key required)
    public function storeAgreement(Request $request): void
    {
        [$d, $lines, $confirm] = $this->readAgreement($request);
        Idempotency::run($request, 'school_agreements.create', function () use ($request, $d, $lines, $confirm) {
            if (!$confirm) $this->overlapWarning($d, null);
            $id = self::insertAgreement($request, $d, $lines, null);
            return [self::loadAgreement($id), 'Agreement ' . Database::value('SELECT agreement_no FROM school_agreements WHERE id = ?', [$id]) . ' saved', 201];
        }, true);
    }

    private static function insertAgreement(Request $request, array $d, array $lines, ?int $renewedFrom): int
    {
        $d['party_id'] ??= Database::value('SELECT party_id FROM schools WHERE id = ?', [$d['school_id']]) ?: null;
        $d['agreement_no'] = Sequence::next('school_agreement');
        $d['renewed_from_id'] = $renewedFrom;
        $d['created_by'] = (int)$request->user['user_id'];
        $id = Database::insert('school_agreements', $d);
        foreach ($lines as $l) Database::insert('school_agreement_lines', ['agreement_id' => $id] + $l);
        Audit::log($request, $renewedFrom ? 'school_agreement_renewed' : 'school_agreement_created', 'school_agreements', $id, null, $d + ['lines' => count($lines)]);
        return $id;
    }

    // PUT /school-agreements/{id}  { …, version }
    public function updateAgreement(Request $request): void
    {
        $id = (int)$request->param('id');
        [$d, $lines, $confirm] = $this->readAgreement($request);
        $loaded = EditVersion::from($request->body());
        $out = Database::transaction(function () use ($request, $id, $d, $lines, $confirm, $loaded) {
            $row = Database::fetch('SELECT * FROM school_agreements WHERE id = ? FOR UPDATE', [$id]);
            if (!$row) throw AppException::notFound('Agreement');
            EditVersion::assert($row, $loaded, 'Agreement ' . $row['agreement_no']);
            if ($row['status'] === 'cancelled') throw AppException::invalidState('A cancelled agreement cannot be changed.');
            if ((int)$row['school_id'] !== $d['school_id']) throw AppException::businessRule('The school of an agreement cannot change — make a new agreement.');
            if (!$confirm && ($row['start_date'] !== $d['start_date'] || $row['end_date'] !== $d['end_date'])) $this->overlapWarning($d, $id);
            [$old, $new] = self::changed($row, $d);
            if ($new) Database::execute('UPDATE school_agreements SET ' . implode(', ', array_map(fn($k) => "`$k` = ?", array_keys($d))) . ', version = version + 1 WHERE id = ?', [...array_values($d), $id]);
            // Lines: keep the ones still listed (and the price rule they wrote), drop the rest, add the new.
            $before = Database::fetchAll('SELECT item_id, size, rate, est_qty, price_rule_id FROM school_agreement_lines WHERE agreement_id = ?', [$id]);
            $byItem = [];
            foreach ($before as $b) $byItem[$b['item_id'] . '|' . $b['size']] = $b;
            $keep = array_map(fn($l) => $l['item_id'] . '|' . $l['size'], $lines);
            foreach ($before as $b) {
                if (!in_array((int)$b['item_id'] . '|' . $b['size'], $keep, true)) {
                    Database::execute('DELETE FROM school_agreement_lines WHERE agreement_id = ? AND item_id = ? AND size = ?', [$id, $b['item_id'], $b['size']]);
                    // The agreed rate no longer stands: switch off every price rule it wrote (all colours of a size).
                    self::deactivateAgreementLineRules($row, (int)$b['item_id'], (string)$b['size'], $b['price_rule_id'] ? (int)$b['price_rule_id'] : null);
                }
            }
            $changedLines = false;
            foreach ($lines as $l) {
                if (isset($byItem[$l['item_id'] . '|' . $l['size']])) {
                    $b = $byItem[$l['item_id'] . '|' . $l['size']];
                    if ((float)$b['rate'] !== $l['rate'] || ($b['est_qty'] === null ? null : (float)$b['est_qty']) !== $l['est_qty']) {
                        Database::execute('UPDATE school_agreement_lines SET rate = ?, est_qty = ? WHERE agreement_id = ? AND item_id = ? AND size = ?', [$l['rate'], $l['est_qty'], $id, $l['item_id'], $l['size']]);
                        $changedLines = true;
                    }
                } else {
                    Database::insert('school_agreement_lines', ['agreement_id' => $id] + $l);
                    $changedLines = true;
                }
            }
            if ($new || $changedLines || count($before) !== count($lines)) {
                Audit::log($request, 'school_agreement_changed', 'school_agreements', $id, $old, $new + ['lines' => count($lines)]);
            }
            return self::loadAgreement($id);
        });
        Response::success($out, 'Agreement saved');
    }

    /**
     * POST /school-agreements/{id}/renew { start_date?, end_date?, expected_strength?, buffer_pct? }  (Idempotency-Key required)
     * The next period with the same items, rates and terms: starts the day after this one ends and runs as long, so next
     * season's production can start as soon as this season ends.
     */
    public function renew(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $start = $in->date('start_date', false, 'Start date');
        $end = $in->date('end_date', false, 'End date');
        $strength = $in->int('expected_strength', false, 0, 100000, 'Expected strength');
        $buffer = $in->num('buffer_pct', false, 0, 200, 'Buffer %');
        $in->done();
        Idempotency::run($request, 'school_agreements.renew', function () use ($request, $id, $start, $end, $strength, $buffer) {
            $a = Database::fetch('SELECT * FROM school_agreements WHERE id = ? FOR UPDATE', [$id]);
            if (!$a) throw AppException::notFound('Agreement');
            if ($a['status'] === 'cancelled') throw AppException::invalidState('A cancelled agreement cannot be renewed — make a new one.');
            if (Database::value("SELECT 1 FROM school_agreements WHERE renewed_from_id = ? AND status = 'active'", [$id])) {
                throw AppException::conflict('This agreement was already renewed.');
            }
            $start ??= (new DateTimeImmutable($a['end_date']))->modify('+1 day')->format('Y-m-d');
            if ($end === null) {
                $months = self::monthsOf($a['start_date'], $a['end_date']);
                $end = $months ? self::addMonths($start, $months) : (new DateTimeImmutable($start))->modify('+' . (int)((strtotime($a['end_date']) - strtotime($a['start_date'])) / 86400) . ' days')->format('Y-m-d');
            }
            $err = self::periodError($start, $end);
            if ($err) throw AppException::validation(['end_date' => $err]);
            $d = [
                'school_id' => (int)$a['school_id'], 'party_id' => $a['party_id'] !== null ? (int)$a['party_id'] : null, 'start_date' => $start, 'end_date' => $end,
                'expected_strength' => $strength ?? (int)$a['expected_strength'], 'buffer_pct' => $buffer ?? (float)$a['buffer_pct'],
                'sets_per_student' => (float)$a['sets_per_student'], 'notes' => $a['notes'], 'terms' => $a['terms'],
            ];
            $lines = array_map(fn($l) => ['item_id' => (int)$l['item_id'], 'size' => (string)$l['size'], 'rate' => (float)$l['rate'], 'est_qty' => $l['est_qty'] !== null ? (float)$l['est_qty'] : null],
                Database::fetchAll('SELECT item_id, size, rate, est_qty FROM school_agreement_lines WHERE agreement_id = ?', [$id]));
            $newId = self::insertAgreement($request, $d, $lines, $id);
            $new = self::loadAgreement($newId);
            return [$new, 'Renewed as ' . $new['agreement_no'] . ' (' . $start . ' to ' . $end . ')', 201];
        }, true);
    }

    /** Whole months in a period that ends the day before an anniversary (1 Jun – 31 Aug = 3), else null. */
    private static function monthsOf(string $start, string $end): ?int
    {
        for ($m = 3; $m <= 60; $m++) if (self::addMonths($start, $m) === $end) return $m;
        return null;
    }

    // POST /school-agreements/{id}/cancel { reason }  (Idempotency-Key required)
    public function cancel(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $in->done();
        Idempotency::run($request, 'school_agreements.cancel', function () use ($request, $id, $reason) {
            $a = Database::fetch('SELECT * FROM school_agreements WHERE id = ? FOR UPDATE', [$id]);
            if (!$a) throw AppException::notFound('Agreement');
            if ($a['status'] === 'cancelled') throw AppException::invalidState('This agreement is already cancelled.');
            $uid = (int)$request->user['user_id'];
            Database::execute("UPDATE school_agreements SET status = 'cancelled', cancel_reason = ?, cancelled_by = ?, cancelled_at = NOW(), version = version + 1 WHERE id = ?", [$reason, $uid, $id]);
            // The rates it agreed stop applying with it (including multi-colour size rules).
            $rules = self::agreementRuleIds($a);
            if ($rules) Database::execute('UPDATE price_rules SET is_active = 0, version = version + 1 WHERE id IN (' . Database::placeholders($rules) . ')', $rules);
            Audit::log($request, 'school_agreement_cancelled', 'school_agreements', $id, ['status' => $a['status']], ['status' => 'cancelled', 'reason' => $reason, 'price_rules_switched_off' => count($rules)]);
            return [self::loadAgreement($id), 'Agreement cancelled'];
        }, true);
    }

    // ── Pre-season plan ─────────────────────────────────────────────────────

    // GET /school-agreements/{id}/plan
    public function plan(Request $request): void
    {
        Response::success(self::planFor(self::loadAgreement((int)$request->param('id'))));
    }

    /**
     * What the agreement needs, item by item, against what the company already has:
     *   expected = strength × (1 + buffer %) × sets per student, rounded up — or the school's own estimate for the item
     *   shortfall = expected − stock (available, every stock location) − open job cards of this school for the item
     * The shortfall of an item is split over its sizes the way the school bought before (even when there is no history),
     * so "Start job card" opens with a size mix to adjust rather than an empty form.
     * When the school has an approved production plan (docs/SCHOOL-PRODUCTION-PLAN.md §7) its quota is the answer for the
     * items it plans: expected = the approved pieces, split over sizes as the plan approved them (basis "plan").
     */
    public static function planFor(array $a): array
    {
        $strength = (int)$a['expected_strength'];
        $factor = (1 + (float)$a['buffer_pct'] / 100) * (float)$a['sets_per_student'];
        $schoolId = (int)$a['school_id'];
        $prodPlan = self::productionPlanFor($schoolId, (int)$a['id']);
        $out = [];
        $totals = [];
        // The plan is per item: the flat line stands for it; with only size lines, the school's estimates of the sizes add up (any size without one = no estimate).
        $groups = [];
        foreach ($a['lines'] as $l) $groups[(int)$l['item_id']][] = $l;
        $perItem = [];
        foreach ($groups as $g) {
            $flat = null;
            $sizeEsts = [];
            foreach ($g as $x) {
                $sz = (string)($x['size'] ?? '');
                if ($sz === '') {
                    $flat = $x;
                } elseif ($x['est_qty'] !== null) {
                    $sizeEsts[$sz] = (float)$x['est_qty'];
                }
            }
            if ($flat) {
                $flat['_size_ests'] = [];
                $perItem[] = $flat;
                continue;
            }
            $first = $g[0];
            $ests = array_column($g, 'est_qty');
            $allEstimated = !in_array(null, $ests, true);
            $first['est_qty'] = $allEstimated ? array_sum(array_map('floatval', $ests)) : null;
            $first['_size_ests'] = $allEstimated ? $sizeEsts : [];
            $perItem[] = $first;
        }
        foreach ($perItem as $l) {
            $itemId = (int)$l['item_id'];
            $planQty = $prodPlan['by_item'][$itemId] ?? null;
            $sizeEsts = $l['_size_ests'] ?? [];
            $hasSizeEst = $planQty === null && !empty($sizeEsts);
            $expected = $planQty !== null ? (float)array_sum($planQty) : ($l['est_qty'] !== null ? (float)$l['est_qty'] : (float)ceil(round($strength * $factor, 6)));
            $variants = Cast::rows(Database::fetchAll(
                'SELECT v.id AS variant_id, v.size, v.variant_sku FROM item_variants v WHERE v.item_id = ? AND v.is_active = 1 ORDER BY v.sort_order, v.id', [$itemId]
            ), [], [], ['variant_id']);
            $vids = array_column($variants, 'variant_id');
            // AN-25: When the item is on the linked School Job Card, align stock and open work strictly to that plan.
            if ($planQty !== null && $prodPlan !== null) {
                $stock = self::planScopedStockByVariant((int)$prodPlan['id'], $vids);
                $open = self::openJobsByVariant($schoolId, $itemId, (int)$prodPlan['id']);
            } else {
                $stock = self::stockByVariant($vids);
                $open = self::openJobsByVariant($schoolId, $itemId, null);
            }
            $sold = self::soldByVariant($schoolId, $vids);
            $whole = $l['uom'] !== 'm';

            if ($hasSizeEst) {
                // AN-25: Retain size-specific agreement estimates on their own sizes instead of spreading across all variants.
                $variantsBySize = [];
                foreach ($variants as $v) {
                    $variantsBySize[(string)($v['size'] ?? '')][] = (int)$v['variant_id'];
                }
                $expectedByVar = array_fill_keys($vids, 0.0);
                foreach ($sizeEsts as $sz => $szQty) {
                    $szVids = $variantsBySize[$sz] ?? [];
                    if (!$szVids) continue;
                    $weights = [];
                    $szSold = 0.0;
                    foreach ($szVids as $sv) $szSold += ($sold[$sv] ?? 0.0);
                    foreach ($szVids as $sv) $weights[$sv] = $szSold > 0 ? ($sold[$sv] ?? 0.0) : 1.0;
                    foreach (self::apportion($szQty, $weights, $whole) as $sv => $q) {
                        $expectedByVar[$sv] = round(($expectedByVar[$sv] ?? 0.0) + $q, 3);
                    }
                }
                $split = [];
                $stockTotal = 0.0;
                $stockByType = ['warehouse' => 0.0, 'shop' => 0.0, 'stall' => 0.0, 'unit' => 0.0, 'in_transit' => 0.0];
                $jobsTotal = 0.0;
                $shortfall = 0.0;
                foreach ($variants as $v) {
                    $vid = $v['variant_id'];
                    $vExp = $expectedByVar[$vid] ?? 0.0;
                    $vStock = (float)($stock[$vid]['total'] ?? 0.0);
                    $vOpen = (float)($open['by_variant'][$vid]['remaining'] ?? 0.0);
                    if ($vExp > 0) {
                        $vShort = round(max(0.0, $vExp - $vStock - $vOpen), 3);
                        if ($whole) $vShort = (float)ceil($vShort);
                        $split[$vid] = $vShort;
                        $shortfall = round($shortfall + $vShort, 3);
                        $stockTotal = round($stockTotal + min($vExp, $vStock), 3);
                        $jobsTotal = round($jobsTotal + min(max(0.0, $vExp - $vStock), $vOpen), 3);
                        foreach (array_keys($stockByType) as $tk) {
                            $stockByType[$tk] = round($stockByType[$tk] + (float)($stock[$vid][$tk] ?? 0.0), 3);
                        }
                    } else {
                        $split[$vid] = 0.0;
                    }
                }
            } else {
                $stockTotal = array_sum(array_map(fn($s) => $s['total'], $stock));
                $stockByType = [
                    'warehouse' => round(array_sum(array_column($stock, 'warehouse')), 3),
                    'shop' => round(array_sum(array_column($stock, 'shop')), 3),
                    'stall' => round(array_sum(array_column($stock, 'stall')), 3),
                    'unit' => round(array_sum(array_column($stock, 'unit')), 3),
                    'in_transit' => round(array_sum(array_column($stock, 'in_transit')), 3),
                ];
                $jobsTotal = array_sum(array_map(fn($j) => $j['remaining'], $open['by_variant']));
                $shortfall = round(max(0, $expected - $stockTotal - $jobsTotal), 3);
                if ($whole) $shortfall = (float)ceil($shortfall);
                // Split the shortfall over sizes.
                $share = [];
                $histTotal = array_sum($sold);
                $planTotal = $planQty !== null ? array_sum($planQty) : 0;
                foreach ($variants as $v) {
                    $vid = $v['variant_id'];
                    $w = $planQty !== null ? ($planTotal > 0 ? ($planQty[$vid] ?? 0) / $planTotal : 0) : ($histTotal > 0 ? ($sold[$vid] ?? 0) / $histTotal : 1 / max(1, count($variants)));
                    $need = max(0, $expected * $w - ($stock[$vid]['total'] ?? 0) - ($open['by_variant'][$vid]['remaining'] ?? 0));
                    $share[$vid] = $need;
                }
                $sum = array_sum($share);
                if ($sum <= 0) $share = array_map(fn($_) => 1.0, $share) ?: [];
                $split = self::apportion($shortfall, $share, $whole);
                $expectedByVar = null;
            }
            $sizes = [];
            foreach ($variants as $v) {
                $vid = $v['variant_id'];
                $sizes[] = $v + [
                    'stock' => round($stock[$vid]['total'] ?? 0, 3), 'open_jobs' => round($open['by_variant'][$vid]['remaining'] ?? 0, 3),
                    'sold_before' => round($sold[$vid] ?? 0, 3), 'suggested' => $split[$vid] ?? 0,
                    'planned' => $planQty !== null ? round($planQty[$vid] ?? 0, 3) : ($expectedByVar !== null ? round($expectedByVar[$vid] ?? 0, 3) : null),
                ];
            }
            $row = [
                'item_id' => $itemId, 'item_name' => $l['item_name'], 'sku' => $l['sku'], 'uom' => $l['uom'], 'item_type' => $l['item_type'], 'rate' => (float)$l['rate'],
                'basis' => $planQty !== null ? 'plan' : ($l['est_qty'] !== null ? 'estimate' : 'strength'), 'expected' => $expected,
                'stock' => [
                    'total' => round($stockTotal, 3),
                    'warehouse' => $stockByType['warehouse'], 'shop' => $stockByType['shop'],
                    'stall' => $stockByType['stall'], 'unit' => $stockByType['unit'],
                    'in_transit' => $stockByType['in_transit'],
                ],
                'open_jobs' => ['qty' => round($jobsTotal, 3), 'cards' => $open['cards']],
                'shortfall' => $shortfall, 'covered_pct' => $expected > 0 ? min(100, round(max(0.0, $expected - $shortfall) * 100 / $expected, 1)) : 100,
                'sizes' => $sizes,
            ];
            $out[] = $row;
            $t = &$totals[$l['uom']];
            $t ??= ['uom' => $l['uom'], 'expected' => 0.0, 'stock' => 0.0, 'open_jobs' => 0.0, 'shortfall' => 0.0];
            $t['expected'] += $expected; $t['stock'] += $stockTotal; $t['open_jobs'] += $jobsTotal; $t['shortfall'] += $shortfall;
            unset($t);
        }
        return [
            'agreement_id' => (int)$a['id'], 'school_id' => $schoolId, 'school_name' => $a['school_name'], 'agreement_no' => $a['agreement_no'],
            'expected_strength' => $strength, 'buffer_pct' => (float)$a['buffer_pct'], 'sets_per_student' => (float)$a['sets_per_student'],
            'students_planned' => (int)ceil($strength * (1 + (float)$a['buffer_pct'] / 100)),
            'lines' => $out, 'totals' => array_values($totals),
            'production_plan' => $prodPlan ? ['id' => $prodPlan['id'], 'plan_no' => $prodPlan['plan_no'], 'revision' => $prodPlan['revision'], 'season' => $prodPlan['season']] : null,
        ];
    }

    /**
     * The school's production plan in force (the one made for this agreement first, else the latest), with its
     * approved pieces by item and size. Null when the school has none.
     * @return ?array{id:int, plan_no:string, revision:int, season:string, by_item: array<int, array<int, float>>}
     */
    public static function productionPlanFor(int $schoolId, ?int $agreementId): ?array
    {
        $p = Database::fetch('SELECT p.id, p.plan_no, p.revision, p.season FROM school_production_plans p WHERE p.school_id = ? AND ' . ProductionPlans::IN_FORCE . '
                               ORDER BY (p.agreement_id <=> ?) DESC, p.id DESC LIMIT 1', [$schoolId, $agreementId]);
        if (!$p) return null;
        $by = [];
        foreach (Database::fetchAll('SELECT item_id, variant_id, SUM(approved_qty) AS q FROM plan_lines WHERE plan_id = ? GROUP BY item_id, variant_id', [(int)$p['id']]) as $r) {
            $by[(int)$r['item_id']][(int)$r['variant_id']] = (float)$r['q'];
        }
        return ['id' => (int)$p['id'], 'plan_no' => $p['plan_no'], 'revision' => (int)$p['revision'], 'season' => $p['season'], 'by_item' => $by];
    }

    /** Available stock per variant, split by where it is. Each (variant, location) is netted before it is summed, so a reservation never hides stock elsewhere. */
    private static function stockByVariant(array $variantIds): array
    {
        if (!$variantIds) return [];
        $rows = Database::fetchAll(
            "SELECT t.variant_id, t.type, SUM(t.avail) AS avail, SUM(t.transit) AS transit FROM (
                SELECT b.variant_id, b.location_id, l.type, GREATEST(SUM(b.on_hand) - SUM(b.reserved), 0) AS avail, SUM(b.in_transit) AS transit
                  FROM stock_balances b JOIN locations l ON l.id = b.location_id AND l.tracks_stock = 1
                 WHERE b.variant_id IN (" . Database::placeholders($variantIds) . ') GROUP BY b.variant_id, b.location_id, l.type) t GROUP BY t.variant_id, t.type', $variantIds);
        $out = [];
        foreach ($rows as $r) {
            $o = &$out[(int)$r['variant_id']];
            $o ??= ['warehouse' => 0.0, 'shop' => 0.0, 'stall' => 0.0, 'unit' => 0.0, 'online' => 0.0, 'in_transit' => 0.0, 'total' => 0.0];
            $o[$r['type']] = ($o[$r['type']] ?? 0) + (float)$r['avail'];
            $o['in_transit'] += (float)$r['transit'];
            $o['total'] += (float)$r['avail'];
            unset($o);
        }
        return $out;
    }

    /** Stock counted by a specific School Job Card (its allocations plus finished pieces made on its own cards). */
    private static function planScopedStockByVariant(int $planId, array $variantIds): array
    {
        if (!$variantIds) return [];
        $ph = Database::placeholders($variantIds);
        $out = [];
        $add = static function (int $vid, string $type, float $qty) use (&$out): void {
            if ($qty <= 0) return;
            $o = &$out[$vid];
            $o ??= ['warehouse' => 0.0, 'shop' => 0.0, 'stall' => 0.0, 'unit' => 0.0, 'online' => 0.0, 'in_transit' => 0.0, 'total' => 0.0];
            $o[$type] = round(($o[$type] ?? 0.0) + $qty, 3);
            $o['total'] = round($o['total'] + $qty, 3);
            unset($o);
        };
        foreach (Database::fetchAll(
            "SELECT a.variant_id, l.type, SUM(a.qty) AS q
               FROM plan_stock_allocations a JOIN locations l ON l.id = a.location_id
              WHERE a.plan_id = ? AND a.variant_id IN ($ph)
              GROUP BY a.variant_id, l.type",
            array_merge([$planId], $variantIds)
        ) as $r) {
            $add((int)$r['variant_id'], (string)$r['type'], (float)$r['q']);
        }
        foreach (Database::fetchAll(
            "SELECT wl.variant_id, l.type, SUM(wl.good_qty) AS q
               FROM work_order_lines wl JOIN work_orders w ON w.id = wl.wo_id JOIN locations l ON l.id = w.receipt_location_id
              WHERE w.plan_id = ? AND w.status <> 'cancelled' AND wl.good_qty > 0 AND wl.variant_id IN ($ph)
              GROUP BY wl.variant_id, l.type",
            array_merge([$planId], $variantIds)
        ) as $r) {
            $add((int)$r['variant_id'], (string)$r['type'], (float)$r['q']);
        }
        return $out;
    }

    /** What this school's job cards for the item still owe (planned − received), per size, with the cards. Scoped to $planId when linked to a School Job Card. */
    private static function openJobsByVariant(int $schoolId, int $itemId, ?int $planId = null): array
    {
        $where = "w.school_id = ? AND w.output_item_id = ? AND w.status NOT IN ('closed','cancelled')";
        $params = [$schoolId, $itemId];
        if ($planId !== null) {
            $where .= ' AND w.plan_id = ?';
            $params[] = $planId;
        }
        $rows = Database::fetchAll(
            "SELECT w.id, w.wo_no, w.status, w.expected_return_date, wl.variant_id, GREATEST(wl.planned_qty - wl.good_qty, 0) AS remaining
               FROM work_orders w JOIN work_order_lines wl ON wl.wo_id = w.id
              WHERE $where ORDER BY w.id", $params);
        $by = [];
        $cards = [];
        foreach ($rows as $r) {
            $vid = (int)$r['variant_id'];
            $by[$vid]['remaining'] = ($by[$vid]['remaining'] ?? 0) + (float)$r['remaining'];
            $c = &$cards[(int)$r['id']];
            $c ??= ['id' => (int)$r['id'], 'wo_no' => $r['wo_no'], 'status' => $r['status'], 'expected_return_date' => $r['expected_return_date'], 'remaining' => 0.0];
            $c['remaining'] = round($c['remaining'] + (float)$r['remaining'], 3);
            unset($c);
        }
        return ['by_variant' => $by, 'cards' => array_values($cards)];
    }

    /** How much of each size this school bought in the last year (orders dispatched + counter bills made for it). */
    private static function soldByVariant(int $schoolId, array $variantIds): array
    {
        if (!$variantIds) return [];
        $ph = Database::placeholders($variantIds);
        $out = [];
        foreach (Database::fetchAll(
            "SELECT sl.variant_id, SUM(sl.qty) AS q FROM sales_order_lines sl JOIN sales_orders so ON so.id = sl.so_id
              WHERE so.school_id = ? AND so.status NOT IN ('draft','cancelled') AND so.order_date >= CURDATE() - INTERVAL 365 DAY AND sl.variant_id IN ($ph) GROUP BY sl.variant_id",
            array_merge([$schoolId], $variantIds)) as $r) $out[(int)$r['variant_id']] = ($out[(int)$r['variant_id']] ?? 0) + (float)$r['q'];
        foreach (Database::fetchAll(
            "SELECT pl.variant_id, SUM(pl.qty) AS q FROM pos_bill_lines pl JOIN pos_bills b ON b.id = pl.bill_id
              WHERE b.school_id = ? AND b.status <> 'void' AND b.billed_at >= CURDATE() - INTERVAL 365 DAY AND pl.variant_id IN ($ph) GROUP BY pl.variant_id",
            array_merge([$schoolId], $variantIds)) as $r) $out[(int)$r['variant_id']] = ($out[(int)$r['variant_id']] ?? 0) + (float)$r['q'];
        return $out;
    }

    /** Split $total over the keys of $weights in proportion; whole numbers (largest remainder) when $whole. */
    public static function apportion(float $total, array $weights, bool $whole): array
    {
        $sum = array_sum($weights);
        if ($total <= 0 || $sum <= 0) return array_map(fn($_) => 0, $weights);
        $out = [];
        $rem = [];
        $given = 0.0;
        foreach ($weights as $k => $w) {
            $exact = $total * $w / $sum;
            $v = $whole ? floor($exact) : round($exact, 3);
            $out[$k] = $v;
            $rem[$k] = $exact - $v;
            $given += $v;
        }
        if ($whole) {
            arsort($rem);
            $left = (int)round($total - $given);
            foreach (array_keys($rem) as $k) {
                if ($left <= 0) break;
                $out[$k]++;
                $left--;
            }
        }
        return $out;
    }

    // ── Use these rates as price rules ──────────────────────────────────────

    /**
     * POST /school-agreements/{id}/apply-rates  (Idempotency-Key required; schools.manage + prices.manage)
     * Writes the agreed rate of every line as a price rule — channel `school`, this school, valid for the agreement dates —
     * in one transaction with one audit row. Run again after a rate changes: the same rules are updated, none is duplicated.
     * Priority 50 (lower wins) so an agreed rate beats the school's ordinary list price whatever date that started.
     */
    /** All price rule IDs belonging to an agreement (primary links + multi-colour size rules written under its agreement_no). */
    private static function agreementRuleIds(array $a): array
    {
        $ids = array_map('intval', Database::fetchColumn('SELECT price_rule_id FROM school_agreement_lines WHERE agreement_id = ? AND price_rule_id IS NOT NULL', [(int)$a['id']]));
        $byName = array_map('intval', Database::fetchColumn(
            "SELECT id FROM price_rules WHERE school_id = ? AND channel = 'school' AND name LIKE ?",
            [(int)$a['school_id'], $a['agreement_no'] . ' · %']
        ));
        return array_values(array_unique(array_merge($ids, $byName)));
    }

    /** Switch off every price rule written for one agreement line (including all colours of a size). */
    private static function deactivateAgreementLineRules(array $a, int $itemId, string $size, ?int $primaryRuleId): void
    {
        $ids = $primaryRuleId ? [$primaryRuleId] : [];
        if ($size !== '') {
            $vids = array_map('intval', Database::fetchColumn('SELECT id FROM item_variants WHERE item_id = ? AND size = ?', [$itemId, $size]));
            if ($vids) {
                $extra = array_map('intval', Database::fetchColumn(
                    "SELECT id FROM price_rules WHERE school_id = ? AND channel = 'school' AND item_id = ? AND variant_id IN (" . Database::placeholders($vids) . ') AND name LIKE ?',
                    array_merge([(int)$a['school_id'], $itemId], $vids, [$a['agreement_no'] . ' · %'])
                ));
                $ids = array_values(array_unique(array_merge($ids, $extra)));
            }
        }
        if ($ids) {
            Database::execute('UPDATE price_rules SET is_active = 0, version = version + 1 WHERE id IN (' . Database::placeholders($ids) . ')', $ids);
        }
    }

    public function applyRates(Request $request): void
    {
        Permission::assert($request, 'prices.manage');
        $id = (int)$request->param('id');
        Idempotency::run($request, 'school_agreements.apply_rates', function () use ($request, $id) {
            $a = Database::fetch('SELECT * FROM school_agreements WHERE id = ? FOR UPDATE', [$id]);
            if (!$a) throw AppException::notFound('Agreement');
            if ($a['status'] === 'cancelled') throw AppException::invalidState('A cancelled agreement has no rates to apply.');
            $uid = (int)$request->user['user_id'];
            $school = Database::fetch('SELECT name FROM schools WHERE id = ?', [$a['school_id']]);
            $created = 0;
            $updated = 0;
            $changes = [];
            foreach (Database::fetchAll('SELECT l.*, i.name AS item_name FROM school_agreement_lines l JOIN items i ON i.id = l.item_id WHERE l.agreement_id = ? FOR UPDATE', [$id]) as $l) {
                // AN-25: A size line applies to EVERY eligible colour/variant of that size, not just LIMIT 1.
                $targets = [];
                if ($l['size'] !== '') {
                    $vars = Database::fetchAll('SELECT id, colour FROM item_variants WHERE item_id = ? AND size = ? AND is_active = 1 ORDER BY id', [(int)$l['item_id'], $l['size']]);
                    if (!$vars) {
                        $vars = Database::fetchAll('SELECT id, colour FROM item_variants WHERE item_id = ? AND size = ? ORDER BY id', [(int)$l['item_id'], $l['size']]);
                    }
                    foreach ($vars as $v) {
                        $targets[] = ['variant_id' => (int)$v['id'], 'colour' => trim((string)($v['colour'] ?? ''))];
                    }
                } else {
                    $targets[] = ['variant_id' => null, 'colour' => ''];
                }
                $multi = count($targets) > 1;
                $primaryRuleId = null;
                $primaryExisting = $l['price_rule_id'] ? Database::fetch('SELECT * FROM price_rules WHERE id = ? FOR UPDATE', [$l['price_rule_id']]) : null;
                foreach ($targets as $t) {
                    $vid = $t['variant_id'];
                    $colourSuffix = $multi && $t['colour'] !== '' ? ' · ' . $t['colour'] : '';
                    $rule = [
                        'name' => mb_substr($a['agreement_no'] . ' · ' . $school['name'] . ' · ' . $l['item_name'] . ($l['size'] !== '' ? ' · ' . $l['size'] : '') . $colourSuffix, 0, 120),
                        'item_id' => (int)$l['item_id'], 'variant_id' => $vid,
                        'channel' => 'school', 'school_id' => (int)$a['school_id'], 'party_id' => null, 'rate' => (float)$l['rate'], 'min_qty' => 0,
                        'valid_from' => $a['start_date'], 'valid_to' => $a['end_date'], 'tax_included' => 1, 'priority' => $l['size'] !== '' ? 49 : 50, 'approved_by' => $uid, 'is_active' => 1,
                    ];
                    $existing = null;
                    if ($primaryExisting && ($primaryExisting['variant_id'] === null ? null : (int)$primaryExisting['variant_id']) === $vid) {
                        $existing = $primaryExisting;
                    } else {
                        $existing = Database::fetch(
                            "SELECT * FROM price_rules WHERE item_id = ? AND variant_id <=> ? AND school_id = ? AND channel = 'school' AND name LIKE ? ORDER BY id DESC LIMIT 1 FOR UPDATE",
                            [(int)$l['item_id'], $vid, (int)$a['school_id'], $a['agreement_no'] . ' · %']
                        );
                    }
                    if ($existing) {
                        $rid = (int)$existing['id'];
                        [$old, $new] = self::changed($existing, $rule);
                        if ($new) {
                            Database::execute('UPDATE price_rules SET ' . implode(', ', array_map(fn($k) => "`$k` = ?", array_keys($rule))) . ', version = version + 1 WHERE id = ?', [...array_values($rule), $rid]);
                            $updated++;
                            $changes[] = ['rule_id' => $rid, 'item' => $l['item_name'] . ($l['size'] !== '' ? ' · ' . $l['size'] : '') . $colourSuffix, 'from' => $old, 'to' => $new];
                        }
                    } else {
                        $rid = Database::insert('price_rules', $rule);
                        $created++;
                        $changes[] = ['rule_id' => $rid, 'item' => $l['item_name'] . ($l['size'] !== '' ? ' · ' . $l['size'] : '') . $colourSuffix, 'rate' => (float)$l['rate']];
                    }
                    $primaryRuleId ??= $rid;
                }
                if ($primaryRuleId !== null && (int)($l['price_rule_id'] ?? 0) !== $primaryRuleId) {
                    Database::execute('UPDATE school_agreement_lines SET price_rule_id = ? WHERE id = ?', [$primaryRuleId, $l['id']]);
                }
            }
            Database::execute('UPDATE school_agreements SET rates_applied_at = NOW() WHERE id = ?', [$id]);
            Audit::log($request, 'school_agreement_rates_applied', 'school_agreements', $id, null, ['created' => $created, 'updated' => $updated, 'rules' => $changes]);
            return [['created' => $created, 'updated' => $updated, 'agreement' => self::loadAgreement($id)], "Price rules: $created added, $updated updated"];
        }, true);
    }
}
