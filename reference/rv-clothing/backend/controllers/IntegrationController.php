<?php
declare(strict_types=1);

/**
 * ST-02 Website Sync & POS Devices — website order intake and shop/stall POS
 * devices in one operations page, plus the sync exception queue (FR-061).
 * Checks (blueprint ST-02):
 *   • the webhook secret is shown ONCE when created or rotated; only its hash is kept
 *   • a duplicate or delayed webhook never duplicates an order (unique event id,
 *     unique external order id)
 *   • an offline device conflict is visible here and can be retried / resolved
 *
 * Webhook contract (the existing website calls it; FR-049..FR-052):
 *   POST /webhooks/website/{store}
 *   X-Webhook-Secret: <secret>
     *   { "event_id": "…", "type": "order.created" | "order.updated" | "order.cancelled",
 *     "order": { "id", "customer": {name, phone, email, company?, gstin?, city?}, "is_b2b"?, "shipping_address"?,
 *                "payment_status"?, "lines": [{ "id"?, "sku" | "variant_id", "qty", "price"?,
 *                "customization"?: { name, role, logo, placement, preview } }] } }
 */
class IntegrationController
{
    private const EVENT_TYPES = ['order.created', 'order.cancelled', 'order.updated'];

    /** ERP order status → the plain status the website shows its customer. */
    private const WEBSITE_STATUS = [
        'draft' => 'received', 'confirmed' => 'confirmed', 'to_produce' => 'in_production', 'ready' => 'ready_to_ship',
        'credit_hold' => 'received',
        'part_dispatched' => 'partly_shipped', 'dispatched' => 'shipped', 'delivered' => 'delivered', 'cancelled' => 'cancelled',
    ];

    // ── Website connector ───────────────────────────────────────────────────

    // GET /integrations/website
    public function connectors(Request $request): void
    {
        Response::success($this->connectorRows(null));
    }

    // GET /integrations/website/{id} — one connector, as the list shows it (its edit page loads it).
    public function connector(Request $request): void
    {
        $rows = $this->connectorRows((int)$request->param('id'));
        if (!$rows) throw AppException::notFound('Connector');
        Response::success($rows[0]);
    }

    private function connectorRows(?int $id): array
    {
        $rows = Database::fetchAll(
            "SELECT c.id, c.version, c.store_id, c.name, c.connector_type, c.api_secret_hint, c.order_id_field, c.fulfil_location_id, l.name AS location_name,
                    c.price_stock_sync, c.is_active, c.last_sync_at,
                    (SELECT COUNT(*) FROM integration_events e WHERE e.connector_id = c.id AND e.status IN ('received','failed')) AS pending,
                    (SELECT COUNT(*) FROM integration_events e WHERE e.connector_id = c.id AND e.status = 'failed') AS failures,
                    (SELECT COUNT(*) FROM sku_mappings m WHERE m.connector_id = c.id) AS mappings
               FROM website_connectors c JOIN locations l ON l.id = c.fulfil_location_id" . ($id !== null ? ' WHERE c.id = ?' : '') . " ORDER BY c.name",
            $id !== null ? [$id] : []
        );
        return array_map(fn($r) => Cast::row($r, [], ['price_stock_sync', 'is_active'], ['fulfil_location_id', 'pending', 'failures', 'mappings']) + [
            'webhook_url' => '/api/webhooks/website/' . rawurlencode($r['store_id']),
        ], $rows);
    }

    // POST /integrations/website { store_id, name, connector_type, order_id_field?, fulfil_location_id, price_stock_sync? }
    public function createConnector(Request $request): void
    {
        $d = $this->readConnector($request);
        [$row, $secret] = Database::transaction(function () use ($request, $d) {
            if (Database::value('SELECT 1 FROM website_connectors WHERE store_id = ?', [$d['store_id']])) throw AppException::conflict('A connector for store ' . $d['store_id'] . ' exists.');
            $secret = 'rvwh_' . bin2hex(random_bytes(24));
            $d['api_secret_hash'] = hash('sha256', $secret);
            $d['api_secret_hint'] = substr($secret, -4);
            $id = Database::insert('website_connectors', $d);
            Audit::log($request, 'website_connector_created', 'website_connectors', $id, null, ['store_id' => $d['store_id']]);
            return [Database::fetch('SELECT id, store_id, name FROM website_connectors WHERE id = ?', [$id]), $secret];
        });
        Response::success($row + ['secret' => $secret, 'webhook_url' => '/api/webhooks/website/' . rawurlencode($d['store_id'])], 'Connected — copy the secret now, it is not shown again', 201);
    }

    // PUT /integrations/website/{id}
    public function updateConnector(Request $request): void
    {
        $id = (int)$request->param('id');
        $d = $this->readConnector($request);
        Database::transaction(function () use ($request, $id, $d) {
            $row = Database::fetch('SELECT * FROM website_connectors WHERE id = ? FOR UPDATE', [$id]);
            if (!$row) throw AppException::notFound('Connector');
            if ($d['store_id'] !== $row['store_id'] && Database::value('SELECT 1 FROM website_connectors WHERE store_id = ?', [$d['store_id']])) throw AppException::conflict('Store id in use.');
            EditVersion::claim('website_connectors', $id, EditVersion::from($request->body()), 'This website connection');
            Database::update('website_connectors', $d, ['id' => $id]);
            [$old, $new] = Audit::diff($row, $d);
            Audit::log($request, 'website_connector_updated', 'website_connectors', $id, $old, $new);
        });
        Response::success(null, 'Connector saved');
    }

    // POST /integrations/website/{id}/rotate — a new secret (shown once).
    public function rotate(Request $request): void
    {
        $id = (int)$request->param('id');
        $secret = 'rvwh_' . bin2hex(random_bytes(24));
        Database::transaction(function () use ($request, $id, $secret) {
            if (Database::execute('UPDATE website_connectors SET api_secret_hash = ?, api_secret_hint = ? WHERE id = ?', [hash('sha256', $secret), substr($secret, -4), $id]) === 0) throw AppException::notFound('Connector');
            Audit::log($request, 'website_secret_rotated', 'website_connectors', $id);
        });
        Response::success(['secret' => $secret], 'New secret — copy it now, it is not shown again');
    }

    // GET /integrations/website/{id}/mappings
    public function mappings(Request $request): void
    {
        Response::success(Cast::rows(Database::fetchAll(
            'SELECT m.id, m.external_variant_id, m.variant_id, v.variant_sku, i.name AS item_name, v.size FROM sku_mappings m
               JOIN item_variants v ON v.id = m.variant_id JOIN items i ON i.id = v.item_id WHERE m.connector_id = ? ORDER BY i.name', [(int)$request->param('id')]
        ), [], [], ['variant_id']));
    }

    // POST /integrations/website/{id}/mappings { external_variant_id, variant_id }
    public function saveMapping(Request $request): void
    {
        $cid = (int)$request->param('id');
        $in = new Input($request->body());
        $ext = $in->str('external_variant_id', true, 80, 'Website variant id');
        $vid = $in->int('variant_id', true, 1, PHP_INT_MAX, 'ERP SKU');
        $in->done();
        Stock::variant($vid);
        Database::transaction(function () use ($request, $cid, $ext, $vid) {
            Database::execute('INSERT INTO sku_mappings (connector_id, external_variant_id, variant_id) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE variant_id = VALUES(variant_id)', [$cid, $ext, $vid]);
            Audit::log($request, 'sku_mapping_saved', 'website_connectors', $cid, null, ['external' => $ext, 'variant_id' => $vid]);
        });
        Response::success(null, 'Mapping saved');
    }

    // DELETE /integrations/mappings/{id}
    public function deleteMapping(Request $request): void
    {
        Database::execute('DELETE FROM sku_mappings WHERE id = ?', [(int)$request->param('id')]);
        Response::success(null, 'Mapping removed');
    }

    // GET /integrations/events?status=&connector_id=
    public function events(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        if ($st = (string)$request->query('status', '')) { $where .= ' AND e.status = ?'; $params[] = $st; }
        if ($cid = (int)$request->query('connector_id', 0)) { $where .= ' AND e.connector_id = ?'; $params[] = $cid; }
        [$rows, $pg] = ListQuery::run($request,
            'e.id, e.connector_id, c.name AS connector_name, e.external_event_id, e.event_type, e.external_order_id, e.status, e.error, e.attempts, e.sales_order_id, so.so_no, e.processed_at, e.created_at',
            'FROM integration_events e JOIN website_connectors c ON c.id = e.connector_id LEFT JOIN sales_orders so ON so.id = e.sales_order_id' . $where,
            $params, ['date' => 'e.created_at'], 'date', 'desc');
        Response::paginated(Cast::rows($rows, [], [], ['connector_id', 'attempts', 'sales_order_id']), $pg);
    }

    // POST /integrations/events/{id}/retry
    public function retry(Request $request): void
    {
        $id = (int)$request->param('id');
        $e = Database::fetch('SELECT * FROM integration_events WHERE id = ?', [$id]);
        if (!$e) throw AppException::notFound('Event');
        if ($e['status'] === 'processed') throw AppException::invalidState('Already processed.');
        $c = Database::fetch('SELECT * FROM website_connectors WHERE id = ?', [$e['connector_id']]);
        $result = self::process($c, $e, (int)$request->user['user_id']);
        Audit::log($request, 'website_event_retried', 'integration_events', $id, null, $result);
        Response::success($result, $result['status'] === 'processed' ? 'Imported' : 'Still failing: ' . $result['error']);
    }

    /**
     * POST /webhooks/website/{store} — public; authenticated by the connector secret.
     * Always answers 2xx for a duplicate so the website stops resending.
     */
    public function webhook(Request $request): void
    {
        RateLimitMiddleware::handle();
        $c = self::connectorFor($request);
        $body = $request->body();
        $eventId = trim((string)($body['event_id'] ?? ''));
        $type = (string)($body['type'] ?? 'order.created');
        $order = is_array($body['order'] ?? null) ? $body['order'] : null;
        if ($eventId === '' || mb_strlen($eventId) > 120 || !$order) Response::error('event_id and order are required', 422);
        if (!in_array($type, self::EVENT_TYPES, true)) {
            Response::error('Unsupported event type "' . mb_substr($type, 0, 40) . '". Send ' . implode(' or ', self::EVENT_TYPES) . '.', 422);
        }
        $ins = Database::execute(
            'INSERT IGNORE INTO integration_events (connector_id, external_event_id, event_type, external_order_id, payload) VALUES (?, ?, ?, ?, ?)',
            [(int)$c['id'], $eventId, mb_substr($type, 0, 40), mb_substr(SalesOrderService::websiteOrderId($c, $order), 0, 80), json_encode($body, JSON_UNESCAPED_UNICODE)]
        );
        if ($ins === 0) {
            Response::success(['status' => 'duplicate'], 'Event already received');
        }
        $e = Database::fetch('SELECT * FROM integration_events WHERE connector_id = ? AND external_event_id = ?', [(int)$c['id'], $eventId]);
        $result = self::process($c, $e, null);
        Response::success($result, $result['status'] === 'processed' ? 'Imported' : 'Queued for review', $result['status'] === 'processed' ? 200 : 202);
    }

    // GET /webhooks/website/{store}/stock — available stock per mapped SKU, when price/stock sync is on.
    public function stockFeed(Request $request): void
    {
        $c = self::connectorFor($request);
        if (!(int)$c['price_stock_sync']) Response::error('Stock sync is off for this store', 403);
        $rows = Database::fetchAll(
            'SELECT m.external_variant_id, v.id, i.school_id, v.variant_sku, COALESCE((SELECT SUM(b.on_hand - b.reserved) FROM stock_balances b WHERE b.variant_id = v.id AND b.location_id = ?), 0) AS available
               FROM sku_mappings m JOIN item_variants v ON v.id = m.variant_id JOIN items i ON i.id = v.item_id WHERE m.connector_id = ? AND v.is_active = 1 AND i.is_active = 1', [(int)$c['fulfil_location_id'], (int)$c['id']]);
        foreach ($rows as &$r) {
            $r['available'] = max(0, (float)$r['available']);
            $p = Pricing::resolve((int)$r['id'], 'online', $r['school_id'] ? (int)$r['school_id'] : null);
            unset($r['id'], $r['school_id']);
            $r['price'] = $p['rate'] ?? null;
        }
        Database::execute('UPDATE website_connectors SET last_sync_at = NOW() WHERE id = ?', [(int)$c['id']]);
        Response::success($rows);
    }

    // GET /webhooks/website/{store}/catalog?page=&per_page=&type= — every active SKU, for mapping and product sync.
    public function catalog(Request $request): void
    {
        $c = self::connectorFor($request);
        if (!(int)$c['price_stock_sync']) Response::error('Price / stock sync is off for this store', 403);
        $page = max(1, (int)$request->query('page', 1));
        $per = min(500, max(1, (int)$request->query('per_page', 200)));
        $params = [(int)$c['fulfil_location_id']];
        $where = ' WHERE i.is_active = 1 AND v.is_active = 1';
        if (in_array($t = (string)$request->query('type', ''), ['fabric', 'garment', 'cut_kit', 'accessory', 'essential'], true)) { $where .= ' AND i.item_type = ?'; $params[] = $t; }
        $total = (int)Database::value('SELECT COUNT(*) FROM item_variants v JOIN items i ON i.id = v.item_id' . $where, array_slice($params, 1));
        $rows = Database::fetchAll(
            "SELECT v.id, v.variant_sku AS sku, v.barcode, i.sku AS style_sku, i.name, i.item_type, i.category, i.uom, v.size, COALESCE(v.colour, i.colour) AS colour,
                    s.name AS school, i.school_id, i.tax_rate, i.hsn_code, i.customizable,
                    COALESCE((SELECT SUM(b.on_hand - b.reserved) FROM stock_balances b WHERE b.variant_id = v.id AND b.location_id = ?), 0) AS available
               FROM item_variants v JOIN items i ON i.id = v.item_id LEFT JOIN schools s ON s.id = i.school_id
             $where ORDER BY i.name, v.sort_order, v.id LIMIT $per OFFSET " . (($page - 1) * $per), $params);
        $out = [];
        foreach ($rows as $r) {
            $p = Pricing::resolve((int)$r['id'], 'online', $r['school_id'] ? (int)$r['school_id'] : null);
            unset($r['id'], $r['school_id']);
            $r['available'] = max(0, (float)$r['available']);
            $r['tax_rate'] = (float)$r['tax_rate'];
            $r['customizable'] = (bool)$r['customizable'];
            $r['price'] = $p['rate'] ?? null; // GST-inclusive; null = not for sale online yet
            $out[] = $r;
        }
        Response::paginated($out, ['page' => $page, 'per_page' => $per, 'total' => $total, 'total_pages' => (int)ceil($total / $per)]);
    }

    // GET /webhooks/website/{store}/orders/{order} — one website order as the ERP sees it now.
    public function orderStatus(Request $request): void
    {
        $c = self::connectorFor($request);
        $ext = (string)$request->param('order');
        $so = Database::fetch('SELECT * FROM sales_orders WHERE external_order_id = ?', [$c['store_id'] . ':' . $ext]);
        if ($so) Response::success(self::orderView($c, $so));
        // Received but not imported (unknown SKU, bad data): the website can show "on hold".
        $e = Database::fetch("SELECT error, created_at FROM integration_events WHERE connector_id = ? AND external_order_id = ? AND status = 'failed' ORDER BY id DESC LIMIT 1", [(int)$c['id'], $ext]);
        if ($e) Response::success(['order_id' => $ext, 'erp_order_no' => null, 'status' => 'on_hold', 'erp_status' => null, 'hold_reason' => $e['error'], 'received_at' => self::iso($e['created_at'])]);
        Response::error('Order ' . $ext . ' was never received by the ERP', 404);
    }

    // GET /webhooks/website/{store}/orders?updated_since=<ISO 8601>&limit= — orders changed since, oldest change first.
    public function orderChanges(Request $request): void
    {
        $c = self::connectorFor($request);
        $raw = (string)$request->query('updated_since', '');
        $ts = $raw === '' ? strtotime('-1 day') : strtotime($raw);
        if ($ts === false) Response::error('updated_since must be an ISO 8601 date-time, e.g. 2026-10-12T10:00:00+05:30', 422);
        $since = date('Y-m-d H:i:s', $ts);
        $limit = min(200, max(1, (int)$request->query('limit', 100)));
        $rows = Database::fetchAll(
            "SELECT so.*, GREATEST(so.updated_at, COALESCE((SELECT MAX(d.updated_at) FROM dispatches d WHERE d.so_id = so.id), so.updated_at)) AS changed_at
               FROM sales_orders so
              WHERE so.source = 'website' AND so.external_order_id LIKE ?
             HAVING changed_at >= ?
              ORDER BY changed_at, so.id LIMIT $limit",
            [str_replace(['%', '_'], ['\\%', '\\_'], $c['store_id']) . ':%', $since]
        );
        $orders = array_map(fn($so) => self::orderView($c, $so), $rows);
        $last = $rows ? self::iso((string)end($rows)['changed_at']) : self::iso($since);
        Response::success(['orders' => $orders, 'next_updated_since' => $last, 'has_more' => count($rows) === $limit]);
    }

    /** The website's view of one order: a simple status, the lines and every shipment with its tracking. */
    private static function orderView(array $c, array $so): array
    {
        $lines = Database::fetchAll(
            'SELECT l.external_line_id, v.variant_sku, l.qty, l.dispatched_qty, l.returned_qty, l.rate, l.amount
               FROM sales_order_lines l JOIN item_variants v ON v.id = l.variant_id WHERE l.so_id = ? ORDER BY l.id', [(int)$so['id']]);
        $ships = Database::fetchAll(
            "SELECT d.dispatch_no, d.status, d.dispatch_date, COALESCE(t.name, d.carrier) AS carrier, d.tracking_no, d.delivered_at, i.invoice_no
               FROM dispatches d LEFT JOIN invoices i ON i.id = d.invoice_id LEFT JOIN transporters t ON t.id = d.transporter_id WHERE d.so_id = ? AND d.status <> 'cancelled' ORDER BY d.id", [(int)$so['id']]);
        $changed = (string)($so['changed_at'] ?? $so['updated_at']);
        foreach ($ships as $s) if ($s['delivered_at'] && $s['delivered_at'] > $changed) $changed = $s['delivered_at'];
        return [
            'order_id'      => substr((string)$so['external_order_id'], strlen((string)$c['store_id']) + 1),
            'erp_order_no'  => $so['so_no'],
            'status'        => self::WEBSITE_STATUS[$so['status']] ?? $so['status'],
            'erp_status'    => $so['status'],
            'cancel_reason' => $so['status'] === 'cancelled' ? $so['cancel_reason'] : null,
            'expected_dispatch_date' => $so['required_date'],
            'total'         => (float)$so['total'],
            'shipping_state_code' => $so['shipping_state_code'],
            'updated_at'    => self::iso($changed),
            'lines'         => array_map(fn($l) => [
                'line_id' => $l['external_line_id'], 'sku' => $l['variant_sku'], 'qty' => (float)$l['qty'],
                'shipped_qty' => (float)$l['dispatched_qty'], 'returned_qty' => (float)$l['returned_qty'],
                'price' => (float)$l['rate'], 'amount' => (float)$l['amount'],
            ], $lines),
            'shipments'     => array_map(fn($s) => [
                'shipment_no' => $s['dispatch_no'], 'status' => $s['status'] === 'packed' ? 'packed' : ($s['status'] === 'in_transit' ? 'shipped' : $s['status']),
                'shipped_on' => $s['dispatch_date'], 'carrier' => $s['carrier'], 'tracking_no' => $s['tracking_no'],
                'delivered_at' => $s['delivered_at'] ? self::iso($s['delivered_at']) : null, 'invoice_no' => $s['invoice_no'],
            ], $ships),
        ];
    }

    /** The connector a website call belongs to, from the store id in the URL and the X-Webhook-Secret header. */
    private static function connectorFor(Request $request): array
    {
        $c = Database::fetch('SELECT * FROM website_connectors WHERE store_id = ? AND is_active = 1', [(string)$request->param('store')]);
        $secret = (string)($request->header('X-Webhook-Secret') ?? '');
        if (!$c || $secret === '' || !hash_equals((string)$c['api_secret_hash'], hash('sha256', $secret))) Response::error('Unknown store or bad secret', 401);
        return $c;
    }

    private static function iso(string $dbTime): string
    {
        return date('c', strtotime($dbTime));
    }

    /** Import or cancel one received event. Failures stay in the queue with the reason. */
    public static function process(array $c, array $e, ?int $userId): array
    {
        $body = json_decode((string)$e['payload'], true) ?: [];
        $order = $body['order'] ?? [];
        Database::execute('UPDATE integration_events SET attempts = attempts + 1 WHERE id = ?', [$e['id']]);
        try {
            $soId = Database::transaction(function () use ($c, $body, $order, $userId) {
                Database::value('SELECT id FROM website_connectors WHERE id = ? FOR UPDATE', [$c['id']]);
                if (($body['type'] ?? 'order.created') === 'order.cancelled') {
                    $ext = $c['store_id'] . ':' . SalesOrderService::websiteOrderId($c, $order);
                    $so = Database::fetch('SELECT * FROM sales_orders WHERE external_order_id = ? FOR UPDATE', [$ext]);
                    if (!$so) throw new AppException('Cancelled order was never imported', 422, 'not_found');
                    $started = (bool)Database::value("SELECT 1 FROM work_orders WHERE sales_order_id = ? AND status IN ('fabric_issued','in_progress','part_received','completed')", [$so['id']]);
                    if ($started || in_array($so['status'], ['part_dispatched', 'dispatched', 'delivered'], true)) {
                        // BR-12: personalisation already started or goods gone — a person decides.
                        Database::insert('sync_issues', ['source' => 'website', 'ref_type' => 'sales_order', 'ref_id' => (int)$so['id'], 'issue_type' => 'import_failed',
                            'details' => 'Website cancelled ' . $so['so_no'] . ' after ' . ($started ? 'production started' : 'dispatch') . ' — decide refund and stock']);
                    } elseif ($so['status'] !== 'cancelled') {
                        SalesOrderService::release((int)$so['id']);
                        Database::execute("UPDATE sales_orders SET status = 'cancelled', cancel_reason = 'Cancelled on the website' WHERE id = ?", [$so['id']]);
                        $open = AccountsLedger::UNALLOCATED_SQL;
                        $receipts = Database::fetchAll("SELECT p.id, p.payment_no, $open AS balance FROM order_payments op JOIN payments p ON p.id = op.payment_id
                            WHERE op.so_id = ? AND op.gateway_key IS NOT NULL AND p.status = 'posted' HAVING balance > 0.004", [$so['id']]);
                        foreach ($receipts as $receipt) {
                            Database::insert('sync_issues', ['source' => 'website', 'ref_type' => 'sales_order', 'ref_id' => (int)$so['id'], 'issue_type' => 'payment',
                                'location_id' => (int)$so['fulfil_location_id'], 'details' => 'Refund ' . $receipt['payment_no'] . ' for cancelled order ' . $so['so_no'] . ': INR ' . $receipt['balance']]);
                        }
                    }
                    return (int)$so['id'];
                }
                [$soId] = SalesOrderService::createFromWebsite($c, $order, $userId);
                return $soId;
            });
            Database::execute("UPDATE integration_events SET status = 'processed', error = NULL, sales_order_id = ?, processed_at = NOW() WHERE id = ?", [$soId, $e['id']]);
            Database::execute("UPDATE sync_issues SET status = 'resolved', resolution = 'Imported on retry', resolved_at = NOW() WHERE ref_type = 'integration_event' AND ref_id = ? AND status = 'open'", [$e['id']]);
            Database::execute('UPDATE website_connectors SET last_sync_at = NOW() WHERE id = ?', [$c['id']]);
            return ['status' => 'processed', 'sales_order_id' => $soId, 'error' => null];
        } catch (AppException $ex) {
            $msg = mb_substr($ex->getMessage(), 0, 500);
            Database::execute("UPDATE integration_events SET status = 'failed', error = ? WHERE id = ?", [$msg, $e['id']]);
            if (!Database::value("SELECT 1 FROM sync_issues WHERE ref_type = 'integration_event' AND ref_id = ? AND status = 'open'", [$e['id']])) {
                Database::insert('sync_issues', ['source' => 'website', 'ref_type' => 'integration_event', 'ref_id' => (int)$e['id'],
                    'issue_type' => $ex->errorCode === 'unknown_sku' ? 'unknown_sku' : 'import_failed', 'details' => 'Order ' . (SalesOrderService::websiteOrderId($c, $order) ?: '?') . ': ' . $msg]);
            }
            return ['status' => 'failed', 'sales_order_id' => null, 'error' => $msg];
        }
    }

    // ── POS devices ─────────────────────────────────────────────────────────

    // GET /pos-devices
    public function devices(Request $request): void
    {
        Response::success($this->deviceRows(null));
    }

    // GET /pos-devices/{id} — one device, as the list shows it (its edit page loads it).
    public function device(Request $request): void
    {
        $rows = $this->deviceRows((int)$request->param('id'));
        if (!$rows) throw AppException::notFound('POS device');
        Response::success($rows[0]);
    }

    private function deviceRows(?int $id): array
    {
        $rows = Database::fetchAll(
            "SELECT d.*, l.name AS location_name, l.type AS location_type,
                    (SELECT GROUP_CONCAT(u.name SEPARATOR ', ') FROM pos_device_cashiers dc JOIN users u ON u.user_id = dc.user_id WHERE dc.device_id = d.id) AS cashiers,
                    (SELECT GROUP_CONCAT(dc.user_id) FROM pos_device_cashiers dc WHERE dc.device_id = d.id) AS cashier_ids,
                    (SELECT COUNT(*) FROM sync_issues s JOIN pos_bills b ON b.id = s.ref_id AND s.ref_type = 'pos_bill' WHERE b.device_id = d.id AND s.status = 'open') AS failures,
                    (SELECT COUNT(*) FROM pos_bills b WHERE b.device_id = d.id AND DATE(b.billed_at) = CURDATE()) AS bills_today
               FROM pos_devices d JOIN locations l ON l.id = d.location_id" . ($id !== null ? ' WHERE d.id = ?' : '') . " ORDER BY l.name, d.name",
            $id !== null ? [$id] : []
        );
        return array_map(function ($r) {
            $r = Cast::row($r, [], ['is_active'], ['location_id', 'failures', 'bills_today']);
            $r['cashier_ids'] = $r['cashier_ids'] ? array_map('intval', explode(',', $r['cashier_ids'])) : [];
            return $r;
        }, $rows);
    }

    // POST /pos-devices | PUT /pos-devices/{id}
    public function saveDevice(Request $request): void
    {
        $id = (int)$request->param('id', 0);
        $in = new Input($request->body());
        $d = [
            'device_code'    => strtoupper((string)$in->str('device_code', true, 30, 'Device ID')),
            'name'           => $in->str('name', true, 80, 'Device name'),
            'location_id'    => $in->int('location_id', true, 1, PHP_INT_MAX, 'Assigned location'),
            'receipt_prefix' => strtoupper((string)$in->str('receipt_prefix', true, 12, 'Receipt prefix')),
            'printer_type'   => $in->enum('printer_type', ['none', 'browser', 'thermal_58', 'thermal_80', 'bluetooth'], false, 'browser'),
            'printer_name'   => $in->str('printer_name', false, 80),
            'offline_policy' => $in->enum('offline_policy', ['allow_review', 'block'], false, 'allow_review'),
            'is_active'      => $in->bool('is_active', true) ? 1 : 0,
        ];
        $cashiers = $in->ids('cashier_ids', false, 100, 'cashier');
        $in->done();
        if (!preg_match('/^[A-Z0-9]{2,12}$/', $d['receipt_prefix'])) throw AppException::validation(['receipt_prefix' => 'Prefix uses 2–12 letters or digits']);
        $loc = Stock::location($d['location_id']);
        if (!(int)$loc['pos_enabled'] || !in_array($loc['type'], ['shop', 'stall'], true)) throw AppException::validation(['location_id' => 'Choose a shop or stall with POS enabled']);
        $saved = Database::transaction(function () use ($request, $id, $d, $cashiers) {
            if (Database::value('SELECT 1 FROM pos_devices WHERE device_code = ? AND id <> ?', [$d['device_code'], $id])) throw AppException::conflict('Device ID in use.');
            if (Database::value('SELECT 1 FROM pos_devices WHERE receipt_prefix = ? AND id <> ?', [$d['receipt_prefix'], $id])) throw AppException::conflict('Receipt prefix in use — receipt numbers must never collide.');
            if ($id) {
                $old = Database::fetch('SELECT * FROM pos_devices WHERE id = ? FOR UPDATE', [$id]);
                if (!$old) throw AppException::notFound('Device');
                if ($old['receipt_prefix'] !== $d['receipt_prefix'] && Database::value('SELECT 1 FROM pos_bills WHERE device_id = ? LIMIT 1', [$id])) {
                    throw AppException::businessRule('This device has bills — its receipt prefix cannot change.');
                }
                EditVersion::claim('pos_devices', $id, EditVersion::from($request->body()), 'This POS device');
                Database::update('pos_devices', $d, ['id' => $id]);
            } else {
                $id = Database::insert('pos_devices', $d);
            }
            Database::execute('DELETE FROM pos_device_cashiers WHERE device_id = ?', [$id]);
            foreach ($cashiers as $u) Database::execute('INSERT INTO pos_device_cashiers (device_id, user_id) VALUES (?, ?)', [$id, $u]);
            Audit::log($request, 'pos_device_saved', 'pos_devices', $id, null, $d + ['cashiers' => $cashiers]);
            return $id;
        });
        Response::success(['id' => $saved], 'Device saved', $request->param('id') ? 200 : 201);
    }

    // ── Sync exceptions (FR-061) ────────────────────────────────────────────

    // GET /sync-issues?status=open|resolved&source=
    public function issues(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        $st = (string)$request->query('status', 'open');
        if (in_array($st, ['open', 'resolved'], true)) { $where .= ' AND s.status = ?'; $params[] = $st; }
        if (in_array($request->query('source'), ['pos', 'website', 'sales'], true)) { $where .= ' AND s.source = ?'; $params[] = $request->query('source'); }
        [$rows, $pg] = ListQuery::run($request,
            "s.*, l.name AS location_name, u.name AS resolved_by_name,
             CASE s.ref_type WHEN 'pos_bill' THEN (SELECT bill_no FROM pos_bills WHERE id = s.ref_id)
                             WHEN 'sales_order' THEN (SELECT so_no FROM sales_orders WHERE id = s.ref_id)
                             WHEN 'integration_event' THEN (SELECT external_order_id FROM integration_events WHERE id = s.ref_id) END AS ref_no",
            'FROM sync_issues s LEFT JOIN locations l ON l.id = s.location_id LEFT JOIN users u ON u.user_id = s.resolved_by' . $where,
            $params, ['date' => 's.created_at'], 'date', 'desc');
        Response::paginated(Cast::rows($rows, [], [], ['ref_id', 'location_id']), $pg, 200, [
            'summary' => ['counts' => Cast::counts("SELECT status AS k, COUNT(*) AS c FROM sync_issues GROUP BY status", [])],
        ]);
    }

    // POST /sync-issues/{id}/resolve { resolution } — the original bill or order is never edited or deleted here.
    public function resolve(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $res = $in->str('resolution', true, 255, 'Resolution');
        $in->done();
        Database::transaction(function () use ($request, $id, $res) {
            $s = Database::fetch('SELECT * FROM sync_issues WHERE id = ? FOR UPDATE', [$id]);
            if (!$s) throw AppException::notFound('Sync issue');
            if ($s['status'] === 'resolved') throw AppException::invalidState('Already resolved.');
            Database::execute("UPDATE sync_issues SET status = 'resolved', resolution = ?, resolved_by = ?, resolved_at = NOW() WHERE id = ?", [$res, (int)$request->user['user_id'], $id]);
            if ($s['ref_type'] === 'pos_bill' && !Database::value("SELECT 1 FROM sync_issues WHERE ref_type = 'pos_bill' AND ref_id = ? AND status = 'open'", [$s['ref_id']])) {
                Database::execute("UPDATE pos_bills SET sync_status = 'resolved' WHERE id = ?", [$s['ref_id']]);
            }
            Audit::log($request, 'sync_issue_resolved', 'sync_issues', $id, null, ['resolution' => $res]);
        });
        Response::success(null, 'Resolved');
    }

    private function readConnector(Request $request): array
    {
        $in = new Input($request->body());
        $d = [
            'store_id'           => $in->str('store_id', true, 80, 'Website / store ID'),
            'name'               => $in->str('name', true, 120, 'Name'),
            'connector_type'     => $in->enum('connector_type', ['woocommerce', 'shopify', 'custom'], true, null, 'Connector type'),
            'order_id_field'     => $in->str('order_id_field', false, 40) ?? 'id',
            'fulfil_location_id' => $in->int('fulfil_location_id', true, 1, PHP_INT_MAX, 'Fulfil from'),
            'price_stock_sync'   => $in->bool('price_stock_sync') ? 1 : 0,
            'is_active'          => $in->bool('is_active', true) ? 1 : 0,
        ];
        $in->done();
        if (!preg_match('/^[A-Za-z0-9._-]+$/', $d['store_id'])) throw AppException::validation(['store_id' => 'Use letters, digits, dot, dash or underscore']);
        if (!(int)Stock::location($d['fulfil_location_id'])['tracks_stock']) throw AppException::validation(['fulfil_location_id' => 'Website orders are fulfilled from a stock location (the website itself holds no stock)']);
        return $d;
    }
}
