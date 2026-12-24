<?php
declare(strict_types=1);

/**
 * Tally export (AC-i): the month's documents as Tally "Import Data" XML — Sales, Purchase, Receipt, Payment,
 * Credit Note, Debit Note and Contra vouchers. There is no general ledger here (docs/ERP-GAP-ANALYSIS.md §10):
 * the books are kept in Tally, and this file is the bridge.
 *
 * Every voucher balances: debits (ISDEEMEDPOSITIVE Yes, AMOUNT negative) equal credits (No, positive). A
 * difference of paise goes to the Round Off ledger; a voucher that is out by more than a rupee is left out of the
 * file and reported, never written unbalanced.
 *
 * Ledger names come from tally_ledger_map (tax, sales, purchase … by key; money accounts by "account:<id>"),
 * expense categories carry their own, and a party's ledger is its name.
 */
final class TallyExport
{
    public const TYPES = [
        'sales' => 'Sales', 'purchase' => 'Purchase', 'receipt' => 'Receipt', 'payment' => 'Payment',
        'credit_note' => 'Credit notes', 'debit_note' => 'Debit notes', 'expense' => 'Expenses', 'contra' => 'Contra', 'journal' => 'Journal',
    ];

    /** key => [label, default ledger name, Tally group]. */
    public const KEYS = [
        'sales' => ['Sales', 'Sales', 'Sales Accounts'], 'sales_return' => ['Sales returns', 'Sales Returns', 'Sales Accounts'],
        'debit_note_income' => ['Debit notes to customers (extra charges)', 'Other Charges Recovered', 'Indirect Incomes'],
        'purchase' => ['Purchase of goods', 'Purchase', 'Purchase Accounts'], 'job_work' => ['Job-work charges', 'Job Work Charges', 'Purchase Accounts'],
        'services' => ['Purchase of services', 'Purchase of Services', 'Indirect Expenses'], 'freight_inward' => ['Freight inward', 'Freight Inward', 'Direct Expenses'],
        'purchase_return' => ['Purchase returns', 'Purchase Returns', 'Purchase Accounts'],
        'cgst_out' => ['Output CGST', 'Output CGST', 'Duties & Taxes'], 'sgst_out' => ['Output SGST', 'Output SGST', 'Duties & Taxes'], 'igst_out' => ['Output IGST', 'Output IGST', 'Duties & Taxes'],
        'cgst_in' => ['Input CGST', 'Input CGST', 'Duties & Taxes'], 'sgst_in' => ['Input SGST', 'Input SGST', 'Duties & Taxes'], 'igst_in' => ['Input IGST', 'Input IGST', 'Duties & Taxes'],
        'round_off' => ['Round off', 'Round Off', 'Indirect Expenses'], 'tds_payable' => ['TDS payable', 'TDS Payable', 'Duties & Taxes'],
        'student_advance' => ['Student advances', 'Student Advances', 'Current Liabilities'], 'exchange_credit' => ['Exchange credit', 'Exchange Credit', 'Current Liabilities'],
        'voucher_credit' => ['Counter voucher liability', 'Counter Voucher Liability', 'Current Liabilities'],
        'voucher_issued' => ['Manual voucher issue', 'Manual Voucher Issue', 'Indirect Expenses'],
        'voucher_released' => ['Voucher expiry or cancellation', 'Voucher Breakage', 'Indirect Incomes'],
        'pos_return_difference' => ['Counter return settlement differences', 'Counter Return Settlement Differences', 'Suspense A/c'],
        'shift_paid_in' => ['Drawer cash-in clearing', 'Drawer Cash-in Clearing', 'Current Liabilities'],
        'shift_paid_out' => ['Drawer cash-out expenses', 'Drawer Cash-out Expenses', 'Indirect Expenses'],
        'salary' => ['Salary payouts', 'Salary Paid', 'Indirect Expenses'], 'salary_advance' => ['Salary advances', 'Salary Advances', 'Loans & Advances (Asset)'],
        'write_off' => ['Document write-offs', 'Document Write-offs', 'Indirect Expenses'],
    ];

    private static array $map = [];
    private static array $partyNames = [];

    public static function ledgerMap(): array
    {
        $map = [];
        foreach (self::KEYS as $k => [, $def]) $map[$k] = $def;
        foreach (Database::fetchAll('SELECT map_key, ledger_name FROM tally_ledger_map') as $r) if (trim($r['ledger_name']) !== '') $map[$r['map_key']] = $r['ledger_name'];
        return $map;
    }

    private static function ledger(string $key): string
    {
        return self::$map[$key] ?? (self::KEYS[$key][1] ?? $key);
    }

    private static function accountLedger(?int $accountId, string $method, ?int $loc): string
    {
        if (!$accountId || !MoneyBook::account($accountId)) $accountId = MoneyBook::defaultAccountId($method, $loc);
        $a = $accountId ? MoneyBook::account($accountId) : null;
        if (!$a) return 'Cash';
        return self::$map['account:' . $a['id']] ?? $a['name'];
    }

    private static function money(?int $id, string $method, ?int $loc, bool $debit, float $amount): array
    {
        if (!$id || !MoneyBook::account($id)) $id = MoneyBook::defaultAccountId($method, $loc);
        return ['ledger' => self::accountLedger($id, $method, $loc), 'dr' => $debit, 'amount' => $amount, 'account_id' => $id];
    }

    private static function billRef(int $id): string
    {
        return 'PB-' . str_pad((string)$id, 5, '0', STR_PAD_LEFT);
    }

    private static function allocation(string $name, float $amount, string $type = 'Agst Ref'): array
    {
        return ['name' => $name, 'amount' => $amount, 'type' => $type];
    }

    private static function partyEntry(string $ledger, bool $debit, float $amount, array $allocations = [], ?string $newReference = null): array
    {
        $remaining = round($amount - array_sum(array_column($allocations, 'amount')), 2);
        if ($remaining > 0) $allocations[] = self::allocation($newReference ?? '', $remaining, $newReference === null ? 'On Account' : 'New Ref');
        return ['ledger' => $ledger, 'dr' => $debit, 'amount' => $amount, 'party' => true, 'allocations' => $allocations];
    }

    private static function linkedAllocations(string $source, int $id, int $partyId, float $limit): array
    {
        if ($source === 'payment') {
            $sql = "SELECT doc_type, doc_id, amount FROM payment_allocations WHERE payment_id = ?
                    UNION ALL SELECT doc_type, doc_id, amount FROM doc_settlements WHERE source_type = 'tds' AND source_id = ? AND status = 'active'";
            $params = [$id, $id];
        } else {
            $sql = "SELECT doc_type, doc_id, amount FROM doc_settlements WHERE source_type = ? AND source_id = ? AND status = 'active'";
            $params = [$source, $id];
        }
        $refs = Database::fetchAll("SELECT a.doc_type, a.doc_id, SUM(a.amount) AS amount, i.invoice_no FROM ($sql) a
            LEFT JOIN invoices i ON a.doc_type = 'invoice' AND i.id = a.doc_id AND i.party_id = ? AND i.status <> 'cancelled'
            LEFT JOIN supplier_bills b ON a.doc_type = 'supplier_bill' AND b.id = a.doc_id AND b.supplier_id = ? AND b.status <> 'cancelled'
            WHERE i.id IS NOT NULL OR b.id IS NOT NULL GROUP BY a.doc_type, a.doc_id, i.invoice_no ORDER BY a.doc_type, a.doc_id", [...$params, $partyId, $partyId]);
        $out = [];
        foreach ($refs as $ref) {
            $amount = min($limit, (float)$ref['amount']);
            if ($amount <= 0) break;
            $out[] = self::allocation($ref['invoice_no'] ?? self::billRef((int)$ref['doc_id']), $amount);
            $limit = round($limit - $amount, 2);
        }
        return $out;
    }

    private static function partyLedger(int $id, string $name, ?string $code): string
    {
        if (!isset(self::$partyNames[$name])) self::$partyNames[$name] = (int)Database::value('SELECT COUNT(*) FROM parties WHERE name = ?', [$name]);
        return self::$partyNames[$name] > 1 && $code ? "$name ($code)" : $name;
    }

    /** Tax entries: output or input heads, split intra (CGST+SGST) or inter-state (IGST). */
    private static function taxEntries(float $tax, string $pos, string $dir, bool $debit): array
    {
        if ($tax <= 0) return [];
        $s = Gst::split($tax, $pos);
        $out = [];
        foreach (['cgst', 'sgst', 'igst'] as $h) if ($s[$h] > 0) $out[] = ['ledger' => self::ledger($h . '_' . $dir), 'dr' => $debit, 'amount' => $s[$h]];
        return $out;
    }

    private static function v(string $type, string $vch, string $date, string $no, ?string $party, string $narr, array $entries, array $extra = []): array
    {
        return ['type' => $type, 'vch' => $vch, 'date' => $date, 'number' => $no, 'party' => $party, 'narration' => $narr, 'entries' => array_values(array_filter($entries, fn($e) => $e['amount'] > 0)), 'reference' => $extra['reference'] ?? null, 'parties' => $extra['parties'] ?? []] + $extra;
    }

    private static function counterSales(string $from, string $to): array
    {
        $groups = $out = [];
        foreach (Database::fetchAll("SELECT b.*, DATE(b.billed_at) AS sale_date, l.code AS location_code, p.name AS party_name,
                       p.code AS party_code, p.gstin, p.state_code, i.invoice_no, i.total AS invoice_total, i.place_of_supply
                  FROM pos_bills b JOIN locations l ON l.id = b.location_id LEFT JOIN parties p ON p.id = b.party_id
                  LEFT JOIN invoices i ON i.source_type = 'pos_bill' AND i.source_id = b.id
                       AND i.doc_type = 'sales' AND i.party_id = b.party_id AND i.status <> 'cancelled'
                 WHERE b.status <> 'void' AND DATE(b.billed_at) BETWEEN ? AND ? ORDER BY sale_date, b.device_id, b.id", [$from, $to]) as $b) {
            $loc = (int)$b['location_id'];
            $net = (float)$b['net_amount'];
            $tax = (float)$b['tax_amount'];
            $account = (float)$b['account_amount'];
            $tenders = ['cash' => (float)$b['cash_amount'], 'upi' => (float)$b['upi_amount'], 'card' => (float)$b['card_amount'],
                'student_advance' => (float)$b['advance_amount'], 'exchange_credit' => (float)$b['exchange_credit'], 'voucher_credit' => (float)$b['voucher_amount']];
            $rejection = match (true) {
                $account < 0 || min($tenders) < 0 || $tax < 0 || $net < $tax => 'Negative tender or invalid tax amount',
                abs(round(array_sum($tenders) + $account - $net, 2)) > 0.01 => 'Recorded tenders do not match the net bill amount',
                $account > 0 && (!$b['invoice_no'] || abs($account - (float)$b['invoice_total']) > 0.004) => 'The on-account tender has no matching receivable invoice',
                default => null,
            };
            if ($rejection) {
                $out[] = self::v('sales', 'Sales', $b['sale_date'], $b['bill_no'], null, '', [], ['rejection' => $rejection]);
                continue;
            }
            $key = $b['device_id'] . ':' . $b['sale_date'];
            $groups[$key] ??= ['head' => $b, 'entries' => [], 'parties' => [], 'count' => 0];
            $group = &$groups[$key];
            $group['count']++;
            $entries = [];
            foreach ($tenders as $method => $amount) {
                if ($amount <= 0) continue;
                $entries[] = isset(self::KEYS[$method]) ? ['ledger' => self::ledger($method), 'dr' => true, 'amount' => $amount] : self::money(null, $method, $loc, true, $amount);
            }
            if ($account > 0) {
                $pid = (int)$b['party_id'];
                $party = self::partyLedger($pid, $b['party_name'], $b['party_code']);
                $group['parties'][$pid] = [$pid, 'debtor'];
                $entries[] = self::partyEntry($party, true, $account, [self::allocation($b['invoice_no'], $account, 'New Ref')]) + ['party_id' => $pid];
            }
            $entries[] = ['ledger' => self::ledger('sales'), 'dr' => false, 'amount' => round($net - $tax, 2)];
            $pos = ($b['customer_gstin'] ?? '') !== '' ? Gst::placeOfSupply(null, $b['customer_gstin']) : ($b['place_of_supply'] ?: Gst::placeOfSupply($b['state_code'], $b['gstin']));
            array_push($entries, ...self::taxEntries($tax, $pos, 'out', false));
            $diff = round(array_sum($tenders) + $account - $net, 2);
            if ($diff !== 0.0) $entries[] = ['ledger' => self::ledger('round_off'), 'dr' => $diff < 0, 'amount' => abs($diff)];
            foreach ($entries as $entry) {
                $entryKey = json_encode([$entry['ledger'], $entry['dr'], $entry['account_id'] ?? null, $entry['allocations'] ?? []], JSON_THROW_ON_ERROR);
                if (!isset($group['entries'][$entryKey])) $group['entries'][$entryKey] = $entry;
                else $group['entries'][$entryKey]['amount'] = round($group['entries'][$entryKey]['amount'] + $entry['amount'], 2);
            }
            unset($group);
        }
        foreach ($groups as $group) {
            $b = $group['head'];
            $number = 'POS-' . $b['device_id'] . '-' . str_replace('-', '', $b['sale_date']);
            $primary = null;
            foreach ($group['entries'] as &$entry) {
                if (!$entry['dr'] || !isset($entry['account_id']) && empty($entry['party'])) continue;
                $entry['party'] = true;
                $primary = $entry['ledger'];
                break;
            }
            unset($entry);
            $out[] = self::v('sales', 'Sales', $b['sale_date'], $number, $primary,
                "Counter sales {$b['location_code']} {$b['sale_date']} (" . Stock::many((float)$group['count'], "bill") . ")", array_values($group['entries']), ['parties' => array_values($group['parties'])]);
        }
        return $out;
    }

    private static function counterReturns(string $from, string $to): array
    {
        $out = [];
        foreach (GstReturns::counterReturns($from, $to) as $r) {
            $h = $r['settlement'];
            $cash = (float)($h['cash_refund'] ?? ($h['refund_type'] === 'refund' ? $h['refund_amount'] : 0));
            $upi = (float)$h['upi_refund'];
            $voucher = (float)$h['voucher_value'];
            $exchange = (float)($h['exchange_value'] ?? ($h['refund_type'] === 'exchange' && $h['exchange_bill_id'] === null ? $r['value'] : 0));
            $account = (float)$h['account_offset'];
            $partyId = $r['party_id'];
            $party = null;
            $parties = [];
            $entries = [['ledger' => self::ledger('sales_return'), 'dr' => true, 'amount' => round(array_sum(array_column($r['lines'], 'taxable')), 2)],
                self::money(null, 'cash', $r['location_id'], false, $cash),
                self::money(null, 'upi', $r['location_id'], false, $upi),
                ['ledger' => self::ledger('exchange_credit'), 'dr' => false, 'amount' => $exchange],
                ['ledger' => self::ledger('voucher_credit'), 'dr' => false, 'amount' => $voucher]];
            if ($partyId && $account > 0) {
                $party = self::partyLedger($partyId, $r['party_name'], $h['party_code']);
                $refs = self::linkedAllocations('credit_note', (int)$h['credit_note_id'], $partyId, $account);
                $entries[] = self::partyEntry($party, false, $account, $refs);
                $parties[] = [$partyId, 'debtor'];
            } else $account = 0.0;
            $heads = ['igst' => 0.0, 'cgst' => 0.0, 'sgst' => 0.0];
            $byRate = [];
            foreach ($r['lines'] as $line) {
                $rate = (string)$line['rate'];
                $byRate[$rate] = ($byRate[$rate] ?? 0.0) + $line['tax'];
            }
            foreach ($byRate as $tax) {
                $split = Gst::split(round($tax, 2), $r['pos']);
                foreach ($heads as $head => $_) $heads[$head] += $split[$head];
            }
            foreach ($heads as $head => $amount) $entries[] = ['ledger' => self::ledger($head . '_out'), 'dr' => true, 'amount' => round($amount, 2)];
            $difference = round($r['value'] - $cash - $upi - $voucher - $exchange - $account, 2);
            if ($difference !== 0.0) $entries[] = ['ledger' => self::ledger('pos_return_difference'), 'dr' => $difference < 0, 'amount' => abs($difference)];
            $out[] = self::v('credit_note', 'Credit Note', $r['date'], $r['no'], $party, 'Counter return ' . $r['no'], $entries,
                ['parties' => $parties, 'reference' => $r['ref']['no'], 'review' => $difference !== 0.0 ? 'Tax value differs from recorded settlements by ' . number_format($difference, 2) . '.' : null]);
        }
        return $out;
    }

    private static function extraPostings(string $from, string $to, array $types, array $movements): array
    {
        $out = $drops = [];
        foreach ($movements as $m) {
            $source = $m['doc_type'];
            $id = $m['doc_id'];
            $amount = $m['amount'];
            if (in_array($source, ['pos_drop_in', 'pos_drop_out'], true)) {
                $drops[$id][$m['direction']] = $m;
                continue;
            }
            $config = match ($source) {
                'salary_paid' => ['payment', 'Payment', 'SAL-' . $id, 'salary'],
                'salary_advance_given' => ['payment', 'Payment', 'ADV-' . $id, 'salary_advance'],
                'salary_advance_returned' => ['receipt', 'Receipt', 'ADVR-' . $id, 'salary_advance'],
                'pos_paid_in' => ['journal', 'Journal', $m['doc_no'], 'shift_paid_in'],
                'pos_paid_out' => ['expense', 'Payment', $m['doc_no'], 'shift_paid_out'],
                'debit_note_refund' => ['receipt', 'Receipt', 'DNR-' . $id, null],
                default => null,
            };
            if (!$config || !in_array($config[0], $types, true)) continue;
            [$type, $kind, $number, $key] = $config;
            $in = $m['direction'] === 'in';
            $money = self::money($m['account_id'], $m['method'], $m['location_id'], $in, $amount);
            $parties = [];
            if ($key === null) {
                $p = Database::fetch('SELECT p.id, p.name, p.code, d.dn_no FROM debit_note_refunds r JOIN debit_notes d ON d.id = r.debit_note_id JOIN parties p ON p.id = d.supplier_id WHERE r.id = ?', [$id]);
                if (!$p) continue;
                $party = self::partyLedger((int)$p['id'], $p['name'], $p['code']);
                $offset = self::partyEntry($party, false, $amount, [self::allocation($p['dn_no'], $amount)]);
                $parties[] = [(int)$p['id'], 'creditor'];
            } else {
                $party = $money['ledger'];
                $offset = ['ledger' => self::ledger($key), 'dr' => !$in, 'amount' => $amount];
            }
            $entries = [$money, $offset];
            if ($source === 'salary_paid') {
                $recovered = (float)Database::value('SELECT advance_recovery FROM payroll_lines WHERE id = ?', [$id]);
                if ($recovered > 0) {
                    $entries[1]['amount'] += $recovered;
                    $entries[] = ['ledger' => self::ledger('salary_advance'), 'dr' => false, 'amount' => $recovered];
                }
            }
            $out[] = self::v($type, $kind, $m['mv_date'], $number, $party, $m['narration'], $entries, ['parties' => $parties, 'reference' => $m['doc_no']]);
        }
        if (in_array('contra', $types, true)) {
            foreach ($drops as $pair) {
                $in = $pair['in'] ?? null;
                $outgoing = $pair['out'] ?? null;
                $m = $in ?? $outgoing;
                if (!$in || !$outgoing || $in['amount'] !== $outgoing['amount'] || $in['account_id'] === $outgoing['account_id']) {
                    $out[] = self::v('contra', 'Contra', $m['mv_date'], $m['doc_no'], null, '', [], ['rejection' => 'Cash drop requires distinct accounts and equal amounts']);
                    continue;
                }
                $debit = self::money($in['account_id'], $in['method'], $in['location_id'], true, $in['amount']);
                $credit = self::money($outgoing['account_id'], $outgoing['method'], $outgoing['location_id'], false, $outgoing['amount']);
                $out[] = self::v('contra', 'Contra', $m['mv_date'], $m['doc_no'], $debit['ledger'], $m['narration'], [$debit, $credit]);
            }
        }
        if (!in_array('journal', $types, true)) return $out;

        foreach (Database::fetchAll("SELECT s.*, COALESCE(i.invoice_no, b.bill_no) AS doc_no, p.id AS party_id, p.name, p.code
               FROM doc_settlements s LEFT JOIN invoices i ON s.doc_type = 'invoice' AND i.id = s.doc_id
               LEFT JOIN supplier_bills b ON s.doc_type = 'supplier_bill' AND b.id = s.doc_id JOIN parties p ON p.id = COALESCE(i.party_id,b.supplier_id)
               WHERE s.status = 'active' AND s.source_type IN ('write_off','round_off','voucher') AND DATE(s.created_at) BETWEEN ? AND ?", [$from, $to]) as $s) {
            $debit = $s['doc_type'] === 'supplier_bill';
            $party = self::partyLedger((int)$s['party_id'], $s['name'], $s['code']);
            $amount = (float)$s['amount'];
            $ref = $debit ? self::billRef((int)$s['doc_id']) : $s['doc_no'];
            $ledger = ['write_off' => 'write_off', 'round_off' => 'round_off', 'voucher' => 'voucher_credit'][$s['source_type']];
            $entries = [self::partyEntry($party, $debit, $amount, [self::allocation($ref, $amount)]), ['ledger' => self::ledger($ledger), 'dr' => !$debit, 'amount' => $amount]];
            $out[] = self::v('journal', 'Journal', substr($s['created_at'], 0, 10), 'SET-' . $s['id'], $party, $s['note'] ?? $s['source_type'], $entries,
                ['parties' => [[(int)$s['party_id'], $debit ? 'creditor' : 'debtor']], 'reference' => $ref]);
        }
        foreach (Database::fetchAll("SELECT *, DATE(issued_at) AS issue_day, DATE(cancelled_at) AS cancel_day,
                    DATE_ADD(expires_on, INTERVAL 1 DAY) AS expiry_day FROM credit_vouchers
                WHERE (source_type = 'manual' AND DATE(issued_at) BETWEEN ? AND ?) OR
                      (balance > 0 AND (DATE(cancelled_at) BETWEEN ? AND ? OR DATE_ADD(expires_on, INTERVAL 1 DAY) BETWEEN ? AND ?))",
            [$from, $to, $from, $to, $from, min($to, date('Y-m-d'))]) as $v) {
            if ($v['source_type'] === 'manual' && $v['issue_day'] >= $from && $v['issue_day'] <= $to) {
                $out[] = self::voucherLiability($v['code'] . '-ISS', $v['issue_day'], false, (float)$v['amount']);
            }
            $release = $v['cancel_day'] ? min($v['cancel_day'], $v['expiry_day']) : $v['expiry_day'];
            if ((float)$v['balance'] > 0 && $release >= $from && $release <= min($to, date('Y-m-d'))) {
                $out[] = self::voucherLiability($v['code'] . '-REL', $release, true, (float)$v['balance']);
            }
        }
        return $out;
    }

    private static function voucherLiability(string $no, string $date, bool $released, float $amount): array
    {
        $liability = self::ledger('voucher_credit');
        return self::v('journal', 'Journal', $date, $no, null, $released ? 'Release unused voucher credit' : 'Issue manual credit voucher', [
            ['ledger' => $liability, 'dr' => $released, 'amount' => $amount],
            ['ledger' => self::ledger($released ? 'voucher_released' : 'voucher_issued'), 'dr' => !$released, 'amount' => $amount],
        ]);
    }

    /** All vouchers of the types in the period. @return array<int, array> */
    public static function vouchers(string $from, string $to, array $types, ?array $movements = null): array
    {
        self::$map = self::ledgerMap();
        foreach (MoneyBook::accounts() as $a) { /* warm */ }
        $out = [];
        $posOf = fn($state, $gstin) => Gst::placeOfSupply($state, $gstin);

        if (in_array('sales', $types, true)) {
            foreach (Database::fetchAll("SELECT i.*, p.name, p.code, p.gstin, p.state_code FROM invoices i LEFT JOIN parties p ON p.id = i.party_id WHERE i.doc_type = 'sales' AND i.status <> 'cancelled' AND i.invoice_date BETWEEN ? AND ? AND NOT " . GstReturns::POS_BOOK_INVOICE . ' ORDER BY i.invoice_date, i.id', [$from, $to]) as $i) {
                $party = self::partyLedger((int)$i['party_id'], (string)($i['name'] ?? 'Cash sales'), $i['code']);
                $e = [self::partyEntry($party, true, (float)$i['total'], [self::allocation($i['invoice_no'], (float)$i['total'], 'New Ref')]), ['ledger' => self::ledger('sales'), 'dr' => false, 'amount' => (float)$i['taxable']]];
                $e = array_merge($e, self::taxEntries((float)$i['tax_amount'], $i['place_of_supply'] ?: $posOf($i['state_code'], $i['gstin']), 'out', false));
                $out[] = self::v('sales', 'Sales', $i['invoice_date'], $i['invoice_no'], $party, 'Sales invoice ' . $i['invoice_no'], $e, ['parties' => [[(int)$i['party_id'], 'debtor']]]);
            }
            array_push($out, ...self::counterSales($from, $to));
        }

        if (in_array('purchase', $types, true)) {
            foreach (Database::fetchAll("SELECT b.*, p.name, p.code, p.gstin, p.state_code FROM supplier_bills b JOIN parties p ON p.id = b.supplier_id WHERE b.status <> 'cancelled' AND b.bill_date BETWEEN ? AND ? ORDER BY b.bill_date, b.id", [$from, $to]) as $b) {
                $party = self::partyLedger((int)$b['supplier_id'], $b['name'], $b['code']);
                $tax = (float)$b['tax_amount'];
                $eligible = (bool)(int)$b['itc_eligible'] && trim((string)$b['gstin']) !== '';
                $ledger = ['job_work' => 'job_work', 'service' => 'services', 'expense' => 'services'][$b['bill_type']] ?? 'purchase';
                $ref = self::billRef((int)$b['id']);
                $e = [self::partyEntry($party, false, (float)$b['total'], [self::allocation($ref, (float)$b['total'], 'New Ref')]), ['ledger' => self::ledger($ledger), 'dr' => true, 'amount' => round((float)$b['taxable'] + ($eligible ? 0 : $tax), 2)],
                      ['ledger' => self::ledger('freight_inward'), 'dr' => true, 'amount' => (float)$b['freight']]];
                if ($eligible) $e = array_merge($e, self::taxEntries($tax, $posOf($b['state_code'], $b['gstin']), 'in', true));
                $out[] = self::v('purchase', 'Purchase', $b['bill_date'], $ref, $party, 'Bill ' . $b['bill_no'] . ($b['bill_type'] === 'job_work' ? ' (job work)' : ''), $e, ['reference' => $b['bill_no'], 'parties' => [[(int)$b['supplier_id'], 'creditor']]]);
            }
        }

        if (in_array('receipt', $types, true) || in_array('payment', $types, true)) {
            foreach (Database::fetchAll("SELECT p.*, pt.name, pt.code FROM payments p JOIN parties pt ON pt.id = p.party_id WHERE p.status = 'posted' AND p.payment_date BETWEEN ? AND ? ORDER BY p.payment_date, p.id", [$from, $to]) as $p) {
                $party = self::partyLedger((int)$p['party_id'], $p['name'], $p['code']);
                $amt = (float)$p['amount'];
                $money = $p['method'] === 'advance' ? ['ledger' => self::ledger('student_advance'), 'dr' => true, 'amount' => $amt]
                    : self::money($p['account_id'] === null ? null : (int)$p['account_id'], $p['method'], $p['location_id'] === null ? null : (int)$p['location_id'], $p['direction'] === 'in', $amt);
                $narr = trim(strtoupper($p['method']) . ' ' . ($p['reference'] ?? '') . ($p['refund_of_id'] ? ' (refund)' : ''));
                if ($p['direction'] === 'in' && in_array('receipt', $types, true)) {
                    $allocations = self::linkedAllocations('payment', (int)$p['id'], (int)$p['party_id'], $amt);
                    $out[] = self::v('receipt', 'Receipt', $p['payment_date'], $p['payment_no'], $party, $narr, [$money, self::partyEntry($party, false, $amt, $allocations)], ['parties' => [[(int)$p['party_id'], 'debtor']]]);
                } elseif ($p['direction'] === 'out' && in_array('payment', $types, true)) {
                    $tds = (float)$p['tds_amount'];
                    $gross = round($amt + $tds, 2);
                    $allocations = self::linkedAllocations('payment', (int)$p['id'], (int)$p['party_id'], $gross);
                    $out[] = self::v('payment', 'Payment', $p['payment_date'], $p['payment_no'], $party, $narr . ($tds > 0 ? ' · TDS ' . number_format($tds, 2) : ''),
                        [self::partyEntry($party, true, $gross, $allocations), $money, ['ledger' => self::ledger('tds_payable'), 'dr' => false, 'amount' => $tds]], ['parties' => [[(int)$p['party_id'], $p['refund_of_id'] ? 'debtor' : 'creditor']]]);
                }
            }
            foreach (Database::fetchAll("SELECT a.*, s.name FROM student_advances a JOIN students s ON s.id = a.student_id WHERE a.kind IN ('deposit', 'refund') AND a.method IN ('cash', 'upi', 'bank') AND DATE(a.created_at) BETWEEN ? AND ? ORDER BY a.created_at, a.id", [$from, $to]) as $a) {
                $adv = self::ledger('student_advance');
                $amt = (float)$a['amount'];
                $money = self::money(null, $a['method'], $a['location_id'] === null ? null : (int)$a['location_id'], $a['kind'] === 'deposit', $amt);
                if ($a['kind'] === 'deposit' && in_array('receipt', $types, true)) {
                    $out[] = self::v('receipt', 'Receipt', substr($a['created_at'], 0, 10), $a['entry_no'], $adv, 'Advance taken: ' . $a['name'], [$money, ['ledger' => $adv, 'dr' => false, 'amount' => $amt, 'party' => true]]);
                } elseif ($a['kind'] === 'refund' && in_array('payment', $types, true)) {
                    $out[] = self::v('payment', 'Payment', substr($a['created_at'], 0, 10), $a['entry_no'], $adv, 'Advance refunded: ' . $a['name'], [['ledger' => $adv, 'dr' => true, 'amount' => $amt, 'party' => true], $money]);
                }
            }
        }

        if (in_array('credit_note', $types, true)) {
            foreach (Database::fetchAll("SELECT i.*, p.name, p.code, p.gstin, p.state_code FROM invoices i LEFT JOIN parties p ON p.id = i.party_id WHERE i.doc_type = 'credit_note' AND i.status <> 'cancelled' AND i.invoice_date BETWEEN ? AND ? AND NOT " . GstReturns::POS_BOOK_INVOICE . ' ORDER BY i.invoice_date, i.id', [$from, $to]) as $i) {
                $party = self::partyLedger((int)$i['party_id'], (string)($i['name'] ?? 'Customer'), $i['code']);
                $taxable = (float)$i['taxable'];
                $tax = (float)$i['tax_amount'];
                if ($i['source_type'] === 'sales_return') {
                    $lines = GstReturns::returnLines($i);
                    if ($lines) { $taxable = round(array_sum(array_column($lines, 'taxable')), 2); $tax = round(array_sum(array_column($lines, 'tax')), 2); }
                }
                $allocations = self::linkedAllocations('credit_note', (int)$i['id'], (int)$i['party_id'], (float)$i['total']);
                $e = [self::partyEntry($party, false, (float)$i['total'], $allocations, $i['invoice_no']), ['ledger' => self::ledger('sales_return'), 'dr' => true, 'amount' => $taxable]];
                $e = array_merge($e, self::taxEntries($tax, $i['place_of_supply'] ?: $posOf($i['state_code'], $i['gstin']), 'out', true));
                $out[] = self::v('credit_note', 'Credit Note', $i['invoice_date'], $i['invoice_no'], $party, 'Credit note ' . $i['invoice_no'], $e, ['parties' => [[(int)$i['party_id'], 'debtor']]]);
            }
            array_push($out, ...self::counterReturns($from, $to));
        }

        if (in_array('debit_note', $types, true)) {
            foreach (Database::fetchAll("SELECT i.*, p.name, p.code, p.gstin, p.state_code FROM invoices i LEFT JOIN parties p ON p.id = i.party_id WHERE i.doc_type = 'debit_note' AND i.status <> 'cancelled' AND i.invoice_date BETWEEN ? AND ? ORDER BY i.invoice_date, i.id", [$from, $to]) as $i) {
                $party = self::partyLedger((int)$i['party_id'], (string)($i['name'] ?? 'Customer'), $i['code']);
                $e = [self::partyEntry($party, true, (float)$i['total'], [self::allocation($i['invoice_no'], (float)$i['total'], 'New Ref')]), ['ledger' => self::ledger('debit_note_income'), 'dr' => false, 'amount' => (float)$i['taxable']]];
                $e = array_merge($e, self::taxEntries((float)$i['tax_amount'], $i['place_of_supply'] ?: $posOf($i['state_code'], $i['gstin']), 'out', false));
                $out[] = self::v('debit_note', 'Debit Note', $i['invoice_date'], $i['invoice_no'], $party, 'Debit note ' . $i['invoice_no'], $e, ['parties' => [[(int)$i['party_id'], 'debtor']]]);
            }
            $itc = GstReturns::vendorNoteItc($from, $to);
            foreach (Database::fetchAll("SELECT d.*, p.name, p.code, p.gstin, p.state_code FROM debit_notes d JOIN parties p ON p.id = d.supplier_id WHERE d.status <> 'cancelled' AND d.dn_date BETWEEN ? AND ? ORDER BY d.dn_date, d.id", [$from, $to]) as $d) {
                $party = self::partyLedger((int)$d['supplier_id'], $d['name'], $d['code']);
                $allocations = self::linkedAllocations('debit_note', (int)$d['id'], (int)$d['supplier_id'], (float)$d['total']);
                $heads = $itc[(int)$d['id']]['itc_reversal'];
                $e = [self::partyEntry($party, true, (float)$d['total'], $allocations, $d['dn_no']),
                    ['ledger' => self::ledger('purchase_return'), 'dr' => false, 'amount' => round((float)$d['taxable'] + (float)$d['tax_amount'] - array_sum($heads), 2)]];
                foreach ($heads as $head => $amount) $e[] = ['ledger' => self::ledger($head . '_in'), 'dr' => false, 'amount' => $amount];
                $out[] = self::v('debit_note', 'Debit Note', $d['dn_date'], $d['dn_no'], $party, 'Supplier debit note ' . $d['dn_no'], $e, ['parties' => [[(int)$d['supplier_id'], 'creditor']]]);
            }
        }

        if (in_array('expense', $types, true)) {
            foreach (Database::fetchAll("SELECT e.*, c.name AS cat, c.tally_ledger FROM expenses e JOIN expense_categories c ON c.id = e.category_id WHERE e.status = 'posted' AND e.expense_date BETWEEN ? AND ? ORDER BY e.expense_date, e.id", [$from, $to]) as $x) {
                $money = self::money($x['account_id'] === null ? null : (int)$x['account_id'], $x['method'], $x['location_id'] === null ? null : (int)$x['location_id'], false, (float)$x['total']);
                $tax = (float)$x['tax_amount'];
                $gstin = strtoupper(trim((string)$x['vendor_gstin']));
                $eligible = (bool)(int)$x['itc_eligible'] && $gstin !== '' && $tax > 0;
                $e = [['ledger' => $x['tally_ledger'] ?: $x['cat'], 'dr' => true, 'amount' => round((float)$x['taxable'] + ($eligible ? 0 : $tax), 2)], $money + ['party' => true]];
                if ($eligible) $e = array_merge($e, self::taxEntries($tax, $posOf(null, $gstin), 'in', true));
                $out[] = self::v('expense', 'Payment', $x['expense_date'], $x['exp_no'], $money['ledger'], $x['cat'] . ': ' . $x['description'] . ($x['vendor_name'] ? ' (' . $x['vendor_name'] . ')' : ''), $e, ['reference' => $x['bill_no']]);
            }
        }

        if (in_array('contra', $types, true)) {
            foreach (Database::fetchAll("SELECT c.* FROM contra_entries c WHERE c.status = 'posted' AND c.contra_date BETWEEN ? AND ? ORDER BY c.contra_date, c.id", [$from, $to]) as $c) {
                $f = MoneyBook::account((int)$c['from_account_id']);
                $t = MoneyBook::account((int)$c['to_account_id']);
                $fl = self::$map['account:' . $f['id']] ?? $f['name'];
                $tl = self::$map['account:' . $t['id']] ?? $t['name'];
                $out[] = self::v('contra', 'Contra', $c['contra_date'], $c['contra_no'], $tl, 'Transfer ' . $f['name'] . ' to ' . $t['name'] . ($c['reference'] ? ' · ' . $c['reference'] : ''),
                    [self::money((int)$t['id'], $t['type'], null, true, (float)$c['amount']) + ['party' => true], self::money((int)$f['id'], $f['type'], null, false, (float)$c['amount'])]);
            }
        }
        array_push($out, ...self::extraPostings($from, $to, $types, $movements ?? MoneyBook::movements($from, $to)));
        usort($out, fn($a, $b) => [$a['date'], $a['vch'], $a['number']] <=> [$b['date'], $b['vch'], $b['number']]);
        return $out;
    }

    /**
     * Balance every voucher (paise to Round Off); the ones that cannot be balanced are returned apart.
     * @return array{0: array, 1: array} [balanced vouchers, skipped [{number, reason}]]
     */
    public static function balance(array $vouchers): array
    {
        $ok = [];
        $skipped = [];
        foreach ($vouchers as $v) {
            if (isset($v['rejection'])) { $skipped[] = ['number' => $v['number'], 'type' => $v['type'], 'reason' => $v['rejection']]; continue; }
            $dr = round(array_sum(array_map(fn($e) => $e['dr'] ? $e['amount'] : 0, $v['entries'])), 2);
            $cr = round(array_sum(array_map(fn($e) => !$e['dr'] ? $e['amount'] : 0, $v['entries'])), 2);
            $diff = round($dr - $cr, 2);
            if (abs($diff) > 1.0) { $skipped[] = ['number' => $v['number'], 'type' => $v['type'], 'reason' => 'Debits ' . number_format($dr, 2) . ' and credits ' . number_format($cr, 2) . ' differ by ' . number_format(abs($diff), 2)]; continue; }
            if (abs($diff) >= 0.005) $v['entries'][] = ['ledger' => self::ledger('round_off'), 'dr' => $diff < 0, 'amount' => abs($diff)];
            $v['amount'] = max($dr, $cr);
            $ok[] = $v;
        }
        return [$ok, $skipped];
    }

    private static function x(string $s): string
    {
        return htmlspecialchars((string)preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F]/', '', $s), ENT_XML1 | ENT_QUOTES, 'UTF-8');
    }

    /** Party ledger masters for the vouchers' parties, plus the mapped ledgers used. */
    public static function mastersXml(array $vouchers): string
    {
        $ledgers = [];
        $parties = [];
        foreach ($vouchers as $v) {
            foreach ($v['parties'] as [$pid, $kind]) $parties[$pid] ??= $kind;
            foreach ($v['entries'] as $e) $ledgers[$e['ledger']] = true;
        }
        $xml = '';
        $groupOf = [];
        foreach (self::KEYS as $k => [, , $grp]) $groupOf[self::ledger($k)] = $grp;
        foreach (MoneyBook::accounts() as $a) $groupOf[self::$map['account:' . $a['id']] ?? $a['name']] = $a['type'] === 'cash' ? 'Cash-in-Hand' : 'Bank Accounts';
        foreach (Database::fetchAll('SELECT name, tally_ledger FROM expense_categories') as $c) $groupOf[$c['tally_ledger'] ?: $c['name']] = 'Indirect Expenses';
        $heads = [self::ledger('cgst_out') => 'Central Tax', self::ledger('cgst_in') => 'Central Tax', self::ledger('sgst_out') => 'State Tax', self::ledger('sgst_in') => 'State Tax', self::ledger('igst_out') => 'Integrated Tax', self::ledger('igst_in') => 'Integrated Tax'];
        $partyLedgers = [];
        if ($parties) {
            foreach (Database::fetchAll('SELECT id, code, name, gstin, state_code, gst_registration, address, city, pin FROM parties WHERE id IN (' . Database::placeholders(array_keys($parties)) . ')', array_keys($parties)) as $p) {
                $name = self::partyLedger((int)$p['id'], $p['name'], $p['code']);
                $partyLedgers[$name] = true;
                $state = Gst::stateName(Gst::stateOf($p['state_code'], $p['gstin']));
                $reg = $p['gstin'] ? ($p['gst_registration'] === 'composition' ? 'Composition' : 'Regular') : 'Unregistered';
                $xml .= '<TALLYMESSAGE xmlns:UDF="TallyUDF"><LEDGER NAME="' . self::x($name) . '" ACTION="Create"><NAME>' . self::x($name) . '</NAME><PARENT>' . ($parties[(int)$p['id']] === 'creditor' ? 'Sundry Creditors' : 'Sundry Debtors') . '</PARENT>'
                    . '<ISBILLWISEON>Yes</ISBILLWISEON><COUNTRYOFRESIDENCE>India</COUNTRYOFRESIDENCE>'
                    . ($state !== '' ? '<LEDSTATENAME>' . self::x($state) . '</LEDSTATENAME>' : '')
                    . ($p['gstin'] ? '<PARTYGSTIN>' . self::x((string)$p['gstin']) . '</PARTYGSTIN>' : '') . '<GSTREGISTRATIONTYPE>' . $reg . '</GSTREGISTRATIONTYPE>'
                    . ($p['address'] || $p['city'] ? '<ADDRESS.LIST TYPE="String"><ADDRESS>' . self::x(trim(($p['address'] ?? '') . ' ' . ($p['city'] ?? '') . ' ' . ($p['pin'] ?? ''))) . '</ADDRESS></ADDRESS.LIST>' : '')
                    . '</LEDGER></TALLYMESSAGE>';
            }
        }
        foreach (array_keys($ledgers) as $name) {
            if (isset($partyLedgers[$name])) continue;
            $grp = $groupOf[$name] ?? 'Indirect Expenses';
            $xml .= '<TALLYMESSAGE xmlns:UDF="TallyUDF"><LEDGER NAME="' . self::x($name) . '" ACTION="Create"><NAME>' . self::x($name) . '</NAME><PARENT>' . self::x($grp) . '</PARENT>'
                . (isset($heads[$name]) ? '<TAXTYPE>GST</TAXTYPE><GSTDUTYHEAD>' . $heads[$name] . '</GSTDUTYHEAD>' : '')
                . ($name === self::ledger('tds_payable') ? '<TAXTYPE>TDS</TAXTYPE>' : '')
                . '</LEDGER></TALLYMESSAGE>';
        }
        return $xml;
    }

    /** The import file. */
    public static function xml(array $vouchers, bool $masters): string
    {
        $company = trim((string)(self::$map['company'] ?? ''));
        $x = '<?xml version="1.0" encoding="UTF-8"?>' . "\n" . '<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>'
            . ($masters ? 'All Masters' : 'Vouchers') . '</REPORTNAME>' . ($company !== '' ? '<STATICVARIABLES><SVCURRENTCOMPANY>' . self::x($company) . '</SVCURRENTCOMPANY></STATICVARIABLES>' : '')
            . '</REQUESTDESC><REQUESTDATA>' . "\n";
        if ($masters) $x .= self::mastersXml($vouchers) . "\n";
        foreach ($vouchers as $v) {
            $x .= '<TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER VCHTYPE="' . self::x($v['vch']) . '" ACTION="Create" OBJVIEW="Accounting Voucher View">'
                . '<DATE>' . str_replace('-', '', $v['date']) . '</DATE><VOUCHERTYPENAME>' . self::x($v['vch']) . '</VOUCHERTYPENAME><VOUCHERNUMBER>' . self::x($v['number']) . '</VOUCHERNUMBER>'
                . ($v['reference'] ? '<REFERENCE>' . self::x($v['reference']) . '</REFERENCE>' : '')
                . ($v['party'] ? '<PARTYLEDGERNAME>' . self::x($v['party']) . '</PARTYLEDGERNAME>' : '')
                . '<NARRATION>' . self::x($v['narration']) . '</NARRATION><ISINVOICE>No</ISINVOICE><PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW>';
            foreach ($v['entries'] as $e) {
                $x .= '<ALLLEDGERENTRIES.LIST><LEDGERNAME>' . self::x($e['ledger']) . '</LEDGERNAME><ISDEEMEDPOSITIVE>' . ($e['dr'] ? 'Yes' : 'No') . '</ISDEEMEDPOSITIVE>'
                    . (!empty($e['party']) ? '<ISPARTYLEDGER>Yes</ISPARTYLEDGER>' : '') . '<AMOUNT>' . ($e['dr'] ? '-' : '') . number_format($e['amount'], 2, '.', '') . '</AMOUNT>';
                foreach ($e['allocations'] ?? [] as $ref) {
                    $x .= '<BILLALLOCATIONS.LIST><NAME>' . self::x($ref['name']) . '</NAME><BILLTYPE>' . $ref['type'] . '</BILLTYPE><AMOUNT>'
                        . ($e['dr'] ? '-' : '') . number_format($ref['amount'], 2, '.', '') . '</AMOUNT></BILLALLOCATIONS.LIST>';
                }
                $x .= '</ALLLEDGERENTRIES.LIST>';
            }
            $x .= '</VOUCHER></TALLYMESSAGE>' . "\n";
        }
        return $x . '</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>' . "\n";
    }

    /** Build everything for a period: balanced vouchers, what was skipped, counts. */
    public static function build(string $from, string $to, array $types): array
    {
        $movements = MoneyBook::movements($from, $to);
        [$ok, $skipped] = self::balance(self::vouchers($from, $to, $types, $movements));
        $by = [];
        foreach ($ok as $v) { $by[$v['type']]['count'] = ($by[$v['type']]['count'] ?? 0) + 1; $by[$v['type']]['amount'] = round(($by[$v['type']]['amount'] ?? 0) + $v['amount'], 2); }
        return ['vouchers' => $ok, 'skipped' => $skipped, 'by_type' => $by, 'count' => count($ok), 'amount' => round(array_sum(array_column($ok, 'amount')), 2),
            'money_reconciliation' => self::reconcileMoney($ok, $movements, $types),
            'party_reconciliation' => count(array_unique($types)) === count(self::TYPES) ? self::reconcileParties($ok, $from, $to) : null];
    }

    private static function reconcileParties(array $vouchers, string $from, string $to): array
    {
        $before = AccountsLedger::balances(date('Y-m-d', strtotime("$from -1 day")));
        $after = AccountsLedger::balances($to);
        $opening = array_column(Database::fetchAll('SELECT id, opening_balance FROM parties WHERE opening_as_of BETWEEN ? AND ?', [$from, $to]), 'opening_balance', 'id');
        $export = [];
        foreach ($vouchers as $v) {
            foreach ($v['entries'] as $e) {
                if (empty($e['party']) || !isset($e['allocations'])) continue;
                $id = $e['party_id'] ?? (count($v['parties']) === 1 ? $v['parties'][0][0] : null);
                if ($id === null) continue;
                $export[$id] = ($export[$id] ?? 0.0) + ($e['dr'] ? $e['amount'] : -$e['amount']);
            }
        }
        $differences = [];
        $matched = 0;
        foreach (array_unique([...array_keys($before), ...array_keys($after), ...array_keys($export)]) as $id) {
            $book = round(($after[$id] ?? 0) - ($before[$id] ?? 0) - (float)($opening[$id] ?? 0), 2);
            $xml = round($export[$id] ?? 0, 2);
            if ($book === 0.0 && $xml === 0.0) continue;
            $difference = round($book - $xml, 2);
            if ($difference === 0.0) { $matched++; continue; }
            $party = Database::fetch('SELECT name, code FROM parties WHERE id = ?', [$id]);
            $differences[] = ['party_id' => $id, 'party' => $party['name'] ?? (string)$id, 'code' => $party['code'] ?? '',
                'book_movement' => $book, 'export_movement' => $xml, 'difference' => $difference];
        }
        return ['matched_parties' => $matched, 'differences' => $differences];
    }

    private static function reconcileMoney(array $vouchers, array $movements, array $types): array
    {
        $exported = $expected = $unmapped = [];
        $sourceTypes = ['pos_cash_in' => 'sales', 'pos_upi_in' => 'sales', 'pos_card_in' => 'sales',
            'pos_cash_refund_out' => 'credit_note', 'pos_upi_refund_out' => 'credit_note',
            'pos_paid_in' => 'journal', 'pos_paid_out' => 'expense', 'pos_drop_in' => 'contra', 'pos_drop_out' => 'contra',
            'expense' => 'expense', 'contra_in' => 'contra', 'contra_out' => 'contra', 'debit_note_refund' => 'receipt',
            'salary_paid' => 'payment', 'salary_advance_given' => 'payment', 'salary_advance_returned' => 'receipt'];
        foreach ($movements as $m) {
            $source = $m['doc_type'];
            $type = $sourceTypes[$source] ?? (in_array($source, ['payment', 'student_advance'], true) ? ($m['direction'] === 'in' ? 'receipt' : 'payment') : null);
            if (!$type || $m['account_id'] === null) $unmapped[$source] = ($unmapped[$source] ?? 0) + 1;
            if (!$type || $m['account_id'] === null || !in_array($type, $types, true)) continue;
            $side = $m['direction'];
            $id = $m['account_id'];
            $expected[$id][$side] = ($expected[$id][$side] ?? 0.0) + $m['amount'];
        }
        foreach ($vouchers as $v) foreach ($v['entries'] as $e) {
            if (!isset($e['account_id'])) continue;
            $id = $e['account_id'];
            $side = $e['dr'] ? 'in' : 'out';
            $exported[$id][$side] = ($exported[$id][$side] ?? 0.0) + $e['amount'];
        }
        $rows = [];
        foreach (array_unique([...array_keys($expected), ...array_keys($exported)]) as $id) {
            $account = MoneyBook::account($id);
            $row = ['account_id' => $id, 'account' => $account['name']];
            foreach (['in', 'out'] as $side) {
                $row['book_' . $side] = round($expected[$id][$side] ?? 0, 2);
                $row['export_' . $side] = round($exported[$id][$side] ?? 0, 2);
                $row['difference_' . $side] = round($row['book_' . $side] - $row['export_' . $side], 2);
            }
            $rows[] = $row;
        }
        return ['accounts' => $rows, 'unmapped_sources' => (object)$unmapped];
    }
}
