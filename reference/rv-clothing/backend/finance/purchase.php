<?php
declare(strict_types=1);

/**
 * Purchase's money movements (contract: backend/finance/README.md).
 *   debit_note_refund           money a vendor paid back against a debit note (in). Payments to vendors are Accounts'.
 *   debit_note_refund_reversal  dated reversing movement when a recorded vendor debit-note refund is reversed (out).
 */
return [
    'debit_note_refund' => function (array $f): array {
        return ['sql' => "SELECT r.refund_date AS mv_date, TIMESTAMP(r.refund_date, TIME(r.created_at)) AS mv_at, r.account_id, NULL AS location_id, r.method,
                                 'in' AS direction, r.amount, 'debit_note_refund' AS doc_type, r.id AS doc_id, dn.dn_no AS doc_no, p.name AS party_name,
                                 CONCAT_WS(' · ', 'Refund of debit note', NULLIF(r.reference, '')) AS narration,
                                 CONCAT('/purchase/returns/debit-notes/', dn.id) AS link
                            FROM debit_note_refunds r JOIN debit_notes dn ON dn.id = r.debit_note_id JOIN parties p ON p.id = dn.supplier_id
                           WHERE dn.status <> 'cancelled'
                             AND (r.status = 'active' OR (r.status = 'reversed' AND COALESCE(r.reversed_on, DATE(r.reversed_at)) IS NOT NULL))
                             AND r.refund_date BETWEEN ? AND ?",
                'params' => [$f['from'], $f['to']]];
    },
    'debit_note_refund_reversal' => function (array $f): array {
        return ['sql' => "SELECT COALESCE(r.reversed_on, DATE(r.reversed_at)) AS mv_date,
                                 COALESCE(r.reversed_at, TIMESTAMP(r.reversed_on, TIME(r.created_at))) AS mv_at,
                                 r.account_id, NULL AS location_id, r.method,
                                 'out' AS direction, r.amount, 'debit_note_refund_reversal' AS doc_type, r.id AS doc_id, dn.dn_no AS doc_no, p.name AS party_name,
                                 CONCAT_WS(' · ', 'Reversal of debit note refund', NULLIF(r.reverse_reason, ''), NULLIF(r.reference, '')) AS narration,
                                 CONCAT('/purchase/returns/debit-notes/', dn.id) AS link
                            FROM debit_note_refunds r JOIN debit_notes dn ON dn.id = r.debit_note_id JOIN parties p ON p.id = dn.supplier_id
                           WHERE dn.status <> 'cancelled'
                             AND r.status = 'reversed'
                             AND COALESCE(r.reversed_on, DATE(r.reversed_at)) BETWEEN ? AND ?",
                'params' => [$f['from'], $f['to']]];
    },
];
