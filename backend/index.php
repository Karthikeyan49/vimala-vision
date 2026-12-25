<?php
declare(strict_types=1);

// --- Bootstrap ----------------------------------------------------------------
define('ROOT_PATH', __DIR__);

require_once ROOT_PATH . '/config/app.php';
require_once ROOT_PATH . '/core/Response.php';

// Hold every answer until the request ends: request keys keep a copy of each
// save's answer, and JSON is gzipped (helpers/ApiOutput.php).
require_once ROOT_PATH . '/helpers/ApiOutput.php';
ApiOutput::start();

// --- Error handling -----------------------------------------------------------
if (defined('APP_ENV') && APP_ENV === 'production') {
    error_reporting(0);
    ini_set('display_errors', '0');
} else {
    error_reporting(E_ALL);
    ini_set('display_errors', '1');
}

set_exception_handler(function (Throwable $e) {
    error_log('[Unhandled] ' . $e->getMessage() . ' in ' . $e->getFile() . ':' . $e->getLine());

    /*
     * Two people saving the same thing at once is a busy moment, not a crash.
     *
     * MariaDB 11.8 refuses an update to a row that changed after this
     * transaction read it (1020, innodb_snapshot_isolation), and any engine can
     * pick a deadlock victim (1213) or give up waiting for a lock (1205). All
     * three used to reach the user as a bare "Internal server error". The first
     * means the record really did change under them; the other two clear on a
     * retry a moment later.
     */
    if ($e instanceof PDOException && class_exists('Response')) {
        $driverCode = (int)($e->errorInfo[1] ?? 0);
        if ($driverCode === 1020) {
            Response::error('This record changed while you were working on it. Reload and try again.', 409);
        }
        if ($driverCode === 1213 || $driverCode === 1205) {
            header('Retry-After: 2');
            Response::error('The system is busy. Please try again in a moment.', 503);
        }
    }

    if (class_exists('Response')) {
        Response::error(
            (!defined('APP_ENV') || APP_ENV === 'development') ? $e->getMessage() : 'Internal server error',
            500
        );
    } else {
        header('Content-Type: application/json');
        http_response_code(500);
        echo json_encode(['success' => false, 'message' => 'Internal server error']);
    }
});

// --- CORS ---------------------------------------------------------------------
$_allowedOrigins = array_filter(array_map('trim', explode(',', defined('CORS_ORIGIN') ? CORS_ORIGIN : '')));
$_allowedOrigins[] = 'http://localhost:8080';
$_allowedOrigins[] = 'http://localhost:8081';
$_allowedOrigins[] = 'http://localhost:5173';          // local dev
$_requestOrigin = $_SERVER['HTTP_ORIGIN'] ?? '';
$_corsHeader = in_array($_requestOrigin, $_allowedOrigins, true) ? $_requestOrigin : ($_allowedOrigins[0] ?? 'https://api.kynetropo.com');
header('Access-Control-Allow-Origin: ' . $_corsHeader);
header('Vary: Origin');
header('Access-Control-Allow-Methods: GET, POST, PUT, PATCH, DELETE, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type, Authorization, X-Requested-With, X-Client-Type, X-Tenant, Idempotency-Key');
header('Access-Control-Max-Age: 86400'); // cache preflight 24h so the browser stops re-sending OPTIONS before every request
unset($_allowedOrigins, $_requestOrigin, $_corsHeader);
header('Content-Type: application/json; charset=UTF-8');

if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(204);
    exit;
}

// --- JWT secret guard ---------------------------------------------------------
if (
    !defined('JWT_SECRET') ||
    strlen(JWT_SECRET) < 32 ||
    JWT_SECRET === 'CHANGE_THIS_TO_A_LONG_RANDOM_STRING_AT_LEAST_64_CHARS'
) {
    error_log('[Config] JWT_SECRET is missing or is still the default placeholder');
    Response::error('Server misconfiguration', 500);
}

// --- 415 Unsupported Media Type -----------------------------------------------
$requestMethod = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
$contentType   = $_SERVER['CONTENT_TYPE'] ?? '';

if (
    in_array($requestMethod, ['POST', 'PUT', 'PATCH'], true) &&
    !empty($contentType) &&
    !str_contains($contentType, 'application/json') &&
    !str_contains($contentType, 'application/x-www-form-urlencoded') &&
    !str_contains($contentType, 'multipart/form-data')
) {
    Response::error('Unsupported Media Type. Use application/json', 415);
}

// --- Requires -----------------------------------------------------------------
require_once ROOT_PATH . '/config/database.php';
require_once ROOT_PATH . '/config/tenancy.php';        // multi-tenant config + TENANCY_ENABLED switch
require_once ROOT_PATH . '/core/AppException.php';
require_once ROOT_PATH . '/core/PlatformDB.php';       // control-plane DB connection
require_once ROOT_PATH . '/core/TenantContext.php';    // per-request tenant resolution + plan gating
require_once ROOT_PATH . '/core/TenantScope.php';      // dev tripwire: unscoped tenant-table queries
require_once ROOT_PATH . '/core/Database.php';
require_once ROOT_PATH . '/core/Request.php';
require_once ROOT_PATH . '/core/Router.php';
require_once ROOT_PATH . '/services/NumberSequence.php';
require_once ROOT_PATH . '/services/FileStore.php';
require_once ROOT_PATH . '/services/PdfCompressor.php';
require_once ROOT_PATH . '/services/ImageCompressor.php';
require_once ROOT_PATH . '/services/WebPush.php';
require_once ROOT_PATH . '/services/ImportEngine.php';
require_once ROOT_PATH . '/services/MovementEngine.php';
require_once ROOT_PATH . '/services/ApprovalWorkflow.php';
require_once ROOT_PATH . '/helpers/JWT.php';
require_once ROOT_PATH . '/helpers/Mailer.php';
require_once ROOT_PATH . '/helpers/Validator.php';
// Beside Validator, and this early, because every controller that writes a
// phone number needs it — including the auth and user ones loaded above the
// the business block further down.
require_once ROOT_PATH . '/helpers/Phone.php';
require_once ROOT_PATH . '/helpers/Email.php';
require_once ROOT_PATH . '/helpers/DeviceSessions.php';
require_once ROOT_PATH . '/helpers/RequestKeys.php';
require_once ROOT_PATH . '/middleware/AuthMiddleware.php';
require_once ROOT_PATH . '/middleware/RateLimitMiddleware.php';

require_once ROOT_PATH . '/models/User.php';
require_once ROOT_PATH . '/models/Product.php';
require_once ROOT_PATH . '/models/Order.php';
require_once ROOT_PATH . '/models/Employee.php';
require_once ROOT_PATH . '/models/AttendanceShift.php';
require_once ROOT_PATH . '/models/Attendance.php';
require_once ROOT_PATH . '/models/AttendanceAnalytics.php';
require_once ROOT_PATH . '/models/HrImport.php';
require_once ROOT_PATH . '/models/Workflow.php';
require_once ROOT_PATH . '/models/Vendor.php';
require_once ROOT_PATH . '/models/PurchaseRequest.php';
require_once ROOT_PATH . '/models/Inventory.php';
require_once ROOT_PATH . '/models/InventoryProduct.php';
require_once ROOT_PATH . '/models/InventoryZone.php';
require_once ROOT_PATH . '/models/InventoryStock.php';
require_once ROOT_PATH . '/models/InventoryMovement.php';
require_once ROOT_PATH . '/models/Payment.php';
require_once ROOT_PATH . '/models/Lead.php';
require_once ROOT_PATH . '/models/Role.php';
require_once ROOT_PATH . '/models/Account.php';
require_once ROOT_PATH . '/models/LeaveType.php';
require_once ROOT_PATH . '/models/LeaveRequest.php';
require_once ROOT_PATH . '/models/LeaveBalance.php';
require_once ROOT_PATH . '/controllers/AuthController.php';

// Admin
require_once ROOT_PATH . '/middleware/AdminMiddleware.php';
require_once ROOT_PATH . '/controllers/admin/AdminSettingsController.php';
require_once ROOT_PATH . '/controllers/admin/AdminEmployeeController.php';
require_once ROOT_PATH . '/controllers/admin/AdminAttendanceController.php';
require_once ROOT_PATH . '/controllers/admin/AdminNotificationController.php';
require_once ROOT_PATH . '/controllers/admin/AdminAttendanceAnalyticsController.php';
require_once ROOT_PATH . '/controllers/admin/AdminHrImportController.php';
require_once ROOT_PATH . '/controllers/admin/AdminLeaveController.php';

// Creatable dropdowns ("Custom Add, saved for reuse")
require_once ROOT_PATH . '/controllers/admin/AdminDropdownOptionsController.php';

// --- Routes -------------------------------------------------------------------
$router = new Router();


// Auth - public
// There is no public registration: the business logins are staff logins, created by
// the owner from User Management and Access Control.
$router->post('/auth/login',    [AuthController::class, 'login']);
$router->post('/auth/refresh',  [AuthController::class, 'refresh']);
$router->post('/auth/forgot-password', [AuthController::class, 'forgotPassword']);
$router->post('/auth/send-otp',        [AuthController::class, 'sendOtp']);
$router->post('/auth/verify-otp',      [AuthController::class, 'verifyOtp']);
$router->post('/auth/reset-password',  [AuthController::class, 'resetPassword']);
$router->post('/auth/logout',   [AuthController::class, 'logout'],  true);
$router->get('/auth/me',        [AuthController::class, 'me'],      true);
// Signed-in devices of the caller's own login (max 2, checklist 2.5).
$router->get('/auth/sessions',         [AuthController::class, 'sessions'],   true);
$router->delete('/auth/sessions/{id}', [AuthController::class, 'endSession'], true);


// Admin Users

// Customer master detail + retention intelligence (database/create_customers_extra.sql)

// Admin Dealer Network and Customer Intelligence





// Notifications
$router->get('/admin/notifications',           [AdminNotificationController::class, 'index'],   'admin');
$router->put('/admin/notifications/read-all',  [AdminNotificationController::class, 'readAll'], 'admin');




// Admin Settings
$router->get('/admin/me/company', [AdminSettingsController::class, 'company'], 'admin');
$router->get('/admin/settings',             [AdminSettingsController::class, 'show'],         'admin');
$router->put('/admin/settings',             [AdminSettingsController::class, 'update'],       'admin');

// ─── Admin Leave ─────────────────────────────────────────────────────────────
$router->get('/admin/leave/calendar',                 [AdminLeaveController::class, 'calendar'],   'admin');
$router->get('/admin/leave/register',                 [AdminLeaveController::class, 'register'],   'admin');
$router->get('/admin/leave/types',                    [AdminLeaveController::class, 'types'],      'admin');
$router->post('/admin/leave/types',                   [AdminLeaveController::class, 'storeType'],  'admin');
$router->put('/admin/leave/types/{id}',               [AdminLeaveController::class, 'updateType'], 'admin');
$router->get('/admin/leave/balances',                 [AdminLeaveController::class, 'balances'],   'admin');
$router->post('/admin/leave/balances/accrue',         [AdminLeaveController::class, 'accrue'],     'admin');
$router->post('/admin/leave/requests/{id}/approve',   [AdminLeaveController::class, 'approve'],    'admin');
$router->post('/admin/leave/requests/{id}/reject',    [AdminLeaveController::class, 'reject'],     'admin');
$router->get('/admin/leave/requests',                 [AdminLeaveController::class, 'index'],      'admin');
$router->post('/admin/leave/requests',                [AdminLeaveController::class, 'store'],      'admin');
// Self-service: a staff member's own leave, gated by the dashboard_leave module
// (see StaffAccess) rather than the Leave Register grant. Filed against the
// login, so it can only ever apply for the caller.
$router->get('/admin/leave/mine',                     [AdminLeaveController::class, 'mine'],       'admin');
$router->post('/admin/leave/mine',                    [AdminLeaveController::class, 'applyMine'],  'admin');

// Dropdown Options (creatable dropdowns — persisted per tenant)
$router->get('/admin/dropdown-options/{key}',          [AdminDropdownOptionsController::class, 'index'], 'admin');
$router->post('/admin/dropdown-options/{key}',         [AdminDropdownOptionsController::class, 'store'], 'admin');
$router->delete('/admin/dropdown-options/{key}/{value}',[AdminDropdownOptionsController::class, 'destroy'], 'admin');

// ─── the business controllers ───────────────────────────────────────────────────────
require_once ROOT_PATH . '/controllers/admin/AdminCustomerController.php';
require_once ROOT_PATH . '/controllers/admin/AdminMachineController.php';
require_once ROOT_PATH . '/controllers/admin/AdminTicketController.php';
require_once ROOT_PATH . '/controllers/admin/AdminWebPushController.php';
require_once ROOT_PATH . '/controllers/admin/AdminProductsController.php';

// ─── the business — require helpers, middleware and controllers ─────────────────────
// Helpers and controllers named below are loaded when they are first used.
spl_autoload_register(static function (string $class): void {
    foreach (['/controllers/admin/', '/helpers/'] as $dir) if (is_file(ROOT_PATH . "$dir$class.php")) { require_once ROOT_PATH . "$dir$class.php"; return; }
});
require_once ROOT_PATH . '/helpers/Mptv.php';
require_once ROOT_PATH . '/helpers/Vv.php';
require_once ROOT_PATH . '/helpers/Connections.php';
require_once ROOT_PATH . '/helpers/Tickets.php';
require_once ROOT_PATH . '/helpers/Stock.php';
require_once ROOT_PATH . '/helpers/InventoryDeletionGuard.php';
// Paging/sorting/counting for list endpoints. Required before the controllers
// that call it, same reason as StaffAccess below.
require_once ROOT_PATH . '/helpers/ListQuery.php';
// Loaded before dispatch, so AdminMiddleware's class_exists('StaffAccess') check
// finds it. That check exists so the API still boots on a server where this file
// has not been uploaded yet — it just falls back to the old guard-only rules.
// The roles a staff record may carry — the six built in, plus any the owner
// added (migration 185). Required BEFORE StaffAccess and before dispatch, so
// both class_exists('StaffRole') guards find it. Those guards exist so the API
// still boots on a server where this file has not been uploaded yet: there,
// only the built-in six are recognised, exactly as before.
require_once ROOT_PATH . '/models/StaffRole.php';
require_once ROOT_PATH . '/helpers/StaffAccess.php';
require_once ROOT_PATH . '/helpers/OperatorLedger.php';
require_once ROOT_PATH . '/helpers/VendorLedger.php';
// Filing documents against a record. Required before the controllers that
// construct it.
require_once ROOT_PATH . '/helpers/EntityDocuments.php';
require_once ROOT_PATH . '/controllers/admin/AdminAttendanceBoundaryController.php';
require_once ROOT_PATH . '/controllers/admin/AdminHubController.php';
require_once ROOT_PATH . '/controllers/admin/AdminGeoController.php';
require_once ROOT_PATH . '/controllers/admin/AdminMachineMovementController.php';
require_once ROOT_PATH . '/controllers/admin/AdminMptvVendorController.php';
require_once ROOT_PATH . '/controllers/admin/AdminMptvPurchaseRequestController.php';
require_once ROOT_PATH . '/controllers/admin/AdminGlobalSearchController.php';
require_once ROOT_PATH . '/controllers/admin/AdminMeController.php';
require_once ROOT_PATH . '/controllers/admin/AdminAccessControlController.php';
require_once ROOT_PATH . '/controllers/admin/AdminInventoryDashboardController.php';
require_once ROOT_PATH . '/controllers/admin/AdminMptvGoodsReceiptController.php';
require_once ROOT_PATH . '/controllers/admin/AdminMptvSaleController.php';
require_once ROOT_PATH . '/controllers/admin/AdminOperatorDuesController.php';
require_once ROOT_PATH . '/controllers/admin/AdminStaffAccessController.php';
require_once ROOT_PATH . '/controllers/admin/AdminStaffRoleController.php';
require_once ROOT_PATH . '/controllers/admin/AdminHrAttendanceController.php';
// ─── v2 ────────────────────────────────────────────────────────────────

// ─── the business routes ────────────────────────────────────────────────────────────


$router->get('/admin/employees',                   [AdminEmployeeController::class, 'index'],   'admin');
$router->post('/admin/employees',                  [AdminEmployeeController::class, 'store'],   'admin');
// Above {id}: a literal segment must be matched before the wildcard.
$router->get('/admin/employees/{id}/documents',                     [AdminEmployeeController::class, 'documents'],      'admin');
$router->post('/admin/employees/{id}/documents',                    [AdminEmployeeController::class, 'uploadDocument'], 'admin');
$router->get('/admin/employees/{id}/documents/{attachment_id}/file', [AdminEmployeeController::class, 'documentFile'],  'admin');
$router->delete('/admin/employees/{id}/documents/{attachment_id}',  [AdminEmployeeController::class, 'deleteDocument'], 'admin');
$router->get('/admin/employees/{id}',              [AdminEmployeeController::class, 'show'],    'admin');
$router->put('/admin/employees/{id}',              [AdminEmployeeController::class, 'update'],  'admin');
// Registered above the {id} route: this router is first-match-wins, unlike
// the React one, which ranks static segments over dynamic ones.
$router->post('/admin/employees/{id}/leave',       [AdminEmployeeController::class, 'leave'],   'admin');
$router->post('/admin/employees/{id}/back',        [AdminEmployeeController::class, 'back'],    'admin');

$router->get('/admin/machines',                    [AdminMachineController::class, 'index'],   'admin');
$router->post('/admin/machines',                   [AdminMachineController::class, 'store'],   'admin');
// Manual stock receipt is an item + quantity operation, not a second item form.
// Bulk serial upload pre-check — the same roles that can receive goods.
$router->post('/admin/machines/serials/check',     [AdminMachineController::class, 'checkSerials'], 'admin');
// the business §6.1/§6.4 — static path MUST come before /admin/machines/{id}
$router->get('/admin/machines/alerts',             [AdminMachineController::class, 'alerts'],  'admin');
// Old stock — boxes handed back (service) held off the shelf.
$router->get('/admin/machines/old-stock',          [AdminMachineController::class, 'oldStock'], 'admin');
$router->post('/admin/machines/{id}/hub',          [AdminMachineController::class, 'assignHub'], 'admin');
$router->get('/admin/machines/{id}/maintenance',   [AdminMachineController::class, 'maintenanceHistory'], 'admin');
$router->post('/admin/machines/{id}/maintenance',  [AdminMachineController::class, 'recordMaintenance'], 'admin');
$router->get('/admin/machines/{id}',               [AdminMachineController::class, 'show'],    'admin');
$router->put('/admin/machines/{id}',               [AdminMachineController::class, 'update'],  'admin');
$router->delete('/admin/machines/{id}',            [AdminMachineController::class, 'destroy'], 'admin');

// Installed technician PWAs register their browser push endpoint here. The
// controller re-checks ownership, so a staff token cannot subscribe another
// technician's device.
$router->get('/admin/web-push/public-key',         [AdminWebPushController::class, 'publicKey'], 'admin');
$router->post('/admin/web-push/subscriptions',     [AdminWebPushController::class, 'subscribe'], 'admin');
$router->delete('/admin/web-push/subscriptions',   [AdminWebPushController::class, 'unsubscribe'], 'admin');
// Sends a real push to the CALLER'S OWN handsets. It is the only thing that can
// prove the VAPID pair, the stored endpoint, the vendor's push service and the
// phone's own notification setting all work — they fail silently and identically.
$router->post('/admin/web-push/test',              [AdminWebPushController::class, 'selfTest'], 'admin');
// the business §2.5/§4.2 — static paths MUST come before /admin/tickets/{id}
// Migration 135 — the technician's accept step and the L2/L3 escalation queue.
// `escalated` is a STATIC path, so it is registered above /admin/tickets/{id};
// below it, "escalated" would be captured as an id and never reach the queue.
// The polling feed behind every live ticket screen. Static, so it sits above
// /admin/tickets/{id} for the same reason `escalated` does. Same audience as
// the list it keeps current — the controller scopes a technician to their own.

// ─── the business — material used on a job (migration 157) ──────────────────────────
// The desk's cross-ticket queue is a STATIC path, so it is registered before
// anything shaped like /admin/tickets/{id} could swallow it. Nothing here moves
// stock except approve(); the controller explains why at length.
// The inventory manager's approve / send back, by line (migration 208).
// The verb matrix is the real gate here: `accept` belongs to field_technician
// alone and the controller re-checks that the ticket is that technician's own,
// so the route list only has to let the technician reach it.
// The technician's whole second action: photo + GPS + defect category in one
// call, which also resolves the ticket. Replaces the check-in / upload /
// check-out / resolve chain the portal used to walk through.


$router->get('/admin/products',                    [AdminProductsController::class, 'index'],   'admin');
$router->post('/admin/products',                   [AdminProductsController::class, 'store'],   'admin');
$router->get('/admin/products/units',      [AdminProductsController::class, 'units'],    'admin');
$router->post('/admin/products/{id}/stock', [AdminProductsController::class, 'addStock'], 'admin');
// Returns, recovery, and one ONT or router by its MAC
$router->get('/admin/returns', [AdminReturnController::class, 'index'], 'admin');
$router->post('/admin/returns', [AdminReturnController::class, 'store'], 'admin');
$router->get('/admin/returns/{id}', [AdminReturnController::class, 'show'], 'admin');
$router->post('/admin/returns/{id}/receive', [AdminReturnController::class, 'receive'], 'admin');
$router->post('/admin/returns/{id}/back', [AdminReturnController::class, 'back'], 'admin');
$router->get('/admin/products/units/{id}', [AdminReturnController::class, 'unit'], 'admin');
$router->get('/admin/recovery', [AdminRecoveryController::class, 'index'], 'admin');
$router->post('/admin/recovery', [AdminRecoveryController::class, 'store'], 'admin');
$router->get('/admin/products/{id}',               [AdminProductsController::class, 'show'],    'admin');
$router->put('/admin/products/{id}',               [AdminProductsController::class, 'update'],  'admin');
$router->delete('/admin/products/{id}',            [AdminProductsController::class, 'destroy'], 'admin');

// Item-level lifecycle actions are above no wildcard on this prefix, but kept
// together so the unified Items page changes a grouped definition atomically.

// Migration 137 — the office accepts or sends back the proof photo, from the
// ticket. field_technician is deliberately absent: the controller refuses a
// technician outright, and the route should not imply otherwise.
// Last GET on this prefix: /open and /{id}/proof are longer paths and must be
// tried before a bare {id} can swallow them. Kept last for that reason — the
// proof/approve POST above is a longer path on a different verb, so it is safe
// above it and would be shadowed nowhere.

// ─── the business — Hubs (req.md §9) ────────────────────────────────────────────────
// Static paths registered before /{id} so /map and /nearest win the match.
$router->get('/admin/hubs',                        [AdminHubController::class, 'index'],    'admin');
$router->post('/admin/hubs',                       [AdminHubController::class, 'store'],    'admin');
$router->get('/admin/hubs/{id}',                   [AdminHubController::class, 'show'],     'admin');
$router->put('/admin/hubs/{id}',                   [AdminHubController::class, 'update'],   'admin');
$router->delete('/admin/hubs/{id}',                [AdminHubController::class, 'destroy'],  'admin');

// Resolving a shortened Maps link. Any signed-in admin may: it only
// follows a Google redirect and hands back where it lands.
$router->get('/admin/geo/resolve',                 [AdminGeoController::class, 'resolve'],        'admin');

// ─── the business — Machine movements (req.md §6.5) ─────────────────────────────────
$router->get('/admin/machine-movements',             [AdminMachineMovementController::class, 'index'],       'admin');
$router->get('/admin/machine-movements/outstanding', [AdminMachineMovementController::class, 'outstanding'], 'admin');
// After /outstanding, so that static path is never captured as an id.
$router->get('/admin/machine-movements/{id}',        [AdminMachineMovementController::class, 'show'],        'admin');
$router->post('/admin/machine-movements',            [AdminMachineMovementController::class, 'store'],       'admin');
$router->delete('/admin/machine-movements/{id}',     [AdminMachineMovementController::class, 'destroy'],     'admin');

// ─── the business — Recharge (req.md §8) ────────────────────────────────────────────
// Recharge plans — the name+amount a customer subscribes to. Registered before
// /admin/recharges so the distinct prefix is unambiguous.
// The single company wallet — top-up and read; recharges draw it down on their own.

// ─── the business — Vendors (migration 156) ─────────────────────────────────────────
// Who the business buys from, and what is still owed to them. `/entries` is a longer
// path on POST than the collection, so the two cannot shadow each other.
$router->get('/admin/mptv-vendors',                [AdminMptvVendorController::class, 'index'],      'admin');
$router->post('/admin/mptv-vendors',               [AdminMptvVendorController::class, 'store'],      'admin');
$router->post('/admin/mptv-vendors/{id}/entries',  [AdminMptvVendorController::class, 'storeEntry'], 'admin');
$router->get('/admin/mptv-vendors/{id}',           [AdminMptvVendorController::class, 'show'],       'admin');
$router->put('/admin/mptv-vendors/{id}',           [AdminMptvVendorController::class, 'update'],     'admin');
$router->delete('/admin/mptv-vendors/{id}',        [AdminMptvVendorController::class, 'destroy'],    'admin');

// ─── the business — Purchase requests (req.md §6.8) ─────────────────────────────────
$router->get('/admin/mptv-purchase-requests',            [AdminMptvPurchaseRequestController::class, 'index'],        'admin');
$router->post('/admin/mptv-purchase-requests',           [AdminMptvPurchaseRequestController::class, 'store'],        'admin');
$router->post('/admin/mptv-purchase-requests/{id}/status',[AdminMptvPurchaseRequestController::class, 'updateStatus'], 'admin');
$router->get('/admin/mptv-purchase-requests/{id}',       [AdminMptvPurchaseRequestController::class, 'show'],         'admin');
$router->put('/admin/mptv-purchase-requests/{id}',       [AdminMptvPurchaseRequestController::class, 'update'],       'admin');
$router->delete('/admin/mptv-purchase-requests/{id}',    [AdminMptvPurchaseRequestController::class, 'destroy'],      'admin');

// ─── the business — Purchase orders (migration 207) ─────────────────────────────────
// The same records, at the stage after a request is confirmed — under their
// own prefix so their own grant (StaffAccess: purchase_orders) decides who may
// confirm, send back, send to the vendor, receive and pay. Static paths first.
$router->get('/admin/mptv-purchase-orders',               [AdminMptvPurchaseRequestController::class, 'indexOrders'], 'admin');
$router->post('/admin/mptv-purchase-orders',              [AdminMptvPurchaseRequestController::class, 'storeOrder'],  'admin');
$router->post('/admin/mptv-purchase-orders/{id}/confirm', [AdminMptvPurchaseRequestController::class, 'confirm'],     'admin');
$router->post('/admin/mptv-purchase-orders/{id}/reject',  [AdminMptvPurchaseRequestController::class, 'rejectOrder'], 'admin');
$router->post('/admin/mptv-purchase-orders/{id}/send',    [AdminMptvPurchaseRequestController::class, 'markSent'],    'admin');
$router->get('/admin/mptv-purchase-orders/{id}',          [AdminMptvPurchaseRequestController::class, 'show'],        'admin');
$router->put('/admin/mptv-purchase-orders/{id}',          [AdminMptvPurchaseRequestController::class, 'updateOrder'], 'admin');
$router->post('/admin/mptv-purchase-orders/{id}/pay',                              [AdminMptvPurchaseRequestController::class, 'recordPayment'],  'admin');
$router->post('/admin/mptv-purchase-orders/{id}/payment-phases',                   [AdminMptvPurchaseRequestController::class, 'addPhase'],       'admin');
$router->post('/admin/mptv-purchase-orders/{id}/payment-phases/{phase_id}/settle', [AdminMptvPurchaseRequestController::class, 'settlePhase'],    'admin');
$router->delete('/admin/mptv-purchase-orders/{id}/payment-phases/{phase_id}',      [AdminMptvPurchaseRequestController::class, 'deletePhase'],    'admin');
$router->get('/admin/mptv-purchase-orders/{id}/documents',                         [AdminMptvPurchaseRequestController::class, 'documents'],      'admin');
$router->post('/admin/mptv-purchase-orders/{id}/documents',                        [AdminMptvPurchaseRequestController::class, 'uploadDocument'], 'admin');
$router->delete('/admin/mptv-purchase-orders/{id}/documents/{attachment_id}',      [AdminMptvPurchaseRequestController::class, 'deleteDocument'], 'admin');

// ─── Goods receipts — one document per delivery (migration 141) ──────────────
// Replaces POST /admin/mptv-purchase-requests/{id}/receive, which received a
// whole purchase in one call and could not express "two of the eight lines
// turned up". Static paths first, as everywhere else in this file.
// The path carries the mptv- prefix for the same reason the class does: the
// template already owns /admin/goods-receipts (line ~486) against its own
// purchase-order GRN tables, and this router is first-match-wins.
$router->post('/admin/mptv-goods-receipts/{id}/void', [AdminMptvGoodsReceiptController::class, 'void'],  'admin');
$router->get('/admin/mptv-goods-receipts',            [AdminMptvGoodsReceiptController::class, 'index'], 'admin');
$router->post('/admin/mptv-goods-receipts',           [AdminMptvGoodsReceiptController::class, 'store'], 'admin');
$router->get('/admin/mptv-goods-receipts/{id}',       [AdminMptvGoodsReceiptController::class, 'show'],  'admin');

// ── Sales (migration 147) — an ONT or a box going to a customer ────────────
// The literal /void path is declared BEFORE /{id}, because this router is
// first-match-wins and {id} would otherwise swallow it.
$router->post('/admin/mptv-sales/{id}/void',    [AdminMptvSaleController::class, 'void'],    'admin');
$router->post('/admin/mptv-sales/{id}/confirm', [AdminMptvSaleController::class, 'confirm'], 'admin');
$router->post('/admin/mptv-sales/{id}/invoice', [AdminMptvSaleController::class, 'invoice'], 'admin');
$router->post('/admin/mptv-sales/{id}/close',   [AdminMptvSaleController::class, 'close'],   'admin');
// One step back down the pipeline. Confirmed -> draft puts the stock back, so
// it is the same audience as confirm, not a wider one.
$router->post('/admin/mptv-sales/{id}/revert',  [AdminMptvSaleController::class, 'revert'],  'admin');
// Registered above the {id} routes for the same reason /void is: a literal
// segment has to be matched before the wildcard that would swallow it.
$router->post('/admin/mptv-sales/{id}/payments', [AdminMptvSaleController::class, 'addPayment'],    'admin');
$router->delete('/admin/mptv-sales/{id}/payments/{paymentId}', [AdminMptvSaleController::class, 'removePayment'], 'admin');
$router->get('/admin/mptv-sales',            [AdminMptvSaleController::class, 'index'], 'admin');
$router->post('/admin/mptv-sales',           [AdminMptvSaleController::class, 'store'], 'admin');
$router->put('/admin/mptv-sales/{id}',       [AdminMptvSaleController::class, 'update'], 'admin');
$router->get('/admin/mptv-sales/{id}',       [AdminMptvSaleController::class, 'show'],  'admin');

// ── What customers owe on their sales (migration 148) ───────────────────────
// The URL keeps its old name so the screens that call it go on working.
$router->post('/admin/operator-dues/{id}/entries', [AdminOperatorDuesController::class, 'storeEntry'], 'admin');
$router->get('/admin/operator-dues',               [AdminOperatorDuesController::class, 'index'],      'admin');
$router->get('/admin/operator-dues/{id}',          [AdminOperatorDuesController::class, 'show'],       'admin');

// ─── Returns & Service (migration 204) — a sold unit back, to service and home ─
// Static paths before /{id}. Governed by the service_returns module.

// ─── Inventory dashboard — the whole lifecycle on one page ───────────────────
// Its own endpoint rather than another section of the generic module dashboard:
// the questions here are "which ones, held by whom, since when", not "how many".
$router->get('/admin/inventory/dashboard', [AdminInventoryDashboardController::class, 'index'], 'admin');

// ─── the business — Reports (req.md §10) ────────────────────────────────────────────

// ─── the business — Dashboard (req.md §4) ───────────────────────────────────────────

// ─── Report builder + curated report library (migration 136) ────────────────
// Guarded the same way the rest of the business reporting is. The engine re-checks
// every dataset against the caller's role itself (guardDefinition), so these
// route guards are the outer fence, not the only one.
require_once ROOT_PATH . '/helpers/ReportEngine.php';
require_once ROOT_PATH . '/helpers/ReportCatalog.php';
require_once ROOT_PATH . '/controllers/admin/AdminReportController.php';

$router->get('/admin/reports',                       [AdminReportController::class, 'index'],              'admin');
$router->post('/admin/reports/run',                  [AdminReportController::class, 'run'],                'admin');

// Per-module and role-aware dashboards. field_technician is included because
// the role view is what a technician lands on after signing in.

// ─── the business — Header search across every record type ──────────────────────────
$router->get('/admin/search',                      [AdminGlobalSearchController::class, 'index'],    'admin');

// ─── the business: HR attendance — the daily register ───────────────────────────────
// Separate from /admin/attendance, which records §3.1 proof-of-visit sessions.
// Everyone marks their own day; only a manager records somebody else's.
$router->get('/admin/hr/attendance/summary',  [AdminHrAttendanceController::class, 'summary'],  'admin');
$router->get('/admin/hr/attendance/me',       [AdminHrAttendanceController::class, 'me'],       'admin');
$router->post('/admin/hr/attendance/check-in',[AdminHrAttendanceController::class, 'checkIn'],  'admin');
$router->post('/admin/hr/attendance/check-out',[AdminHrAttendanceController::class,'checkOut'], 'admin');
$router->post('/admin/hr/attendance/mark',    [AdminHrAttendanceController::class, 'mark'],     'admin');
$router->post('/admin/hr/attendance/mark-bulk', [AdminHrAttendanceController::class, 'markBulk'], 'admin');
// §3.3 — where office staff may clock in from. Under /admin/hr/attendance so
// StaffAccess resolves it to the `hr_attendance` module by prefix, which is held
// by L3 and admin only — exactly who §3.3 says defines the boundary.
$router->get('/admin/hr/attendance/boundaries',       [AdminAttendanceBoundaryController::class, 'index'],   'admin');
$router->post('/admin/hr/attendance/boundaries',      [AdminAttendanceBoundaryController::class, 'store'],   'admin');
$router->put('/admin/hr/attendance/boundaries/{id}',  [AdminAttendanceBoundaryController::class, 'update'],  'admin');
$router->delete('/admin/hr/attendance/boundaries/{id}',[AdminAttendanceBoundaryController::class, 'destroy'],'admin');

$router->get('/admin/hr/attendance',          [AdminHrAttendanceController::class, 'index'],    'admin');
$router->delete('/admin/hr/attendance/{id}',  [AdminHrAttendanceController::class, 'destroy'],  'admin');
// Last on this prefix — /summary, /me and /boundaries must all be tried first.
$router->get('/admin/hr/attendance/{id}',     [AdminHrAttendanceController::class, 'show'],     'admin');

// Who am I — the UI reads this to pick a navigation set (§5.1).
$router->get('/admin/me',                          [AdminMeController::class, 'show'],               'admin');
// Your own contact details and your own password — everybody who can sign in,
// including a Field Technician on the fixed portal. `/admin/me` is in
// StaffAccess::ALWAYS_ALLOWED, so these are not gated on a module: a person
// with no modules at all still has an account to look after. Role is absent
// from both by design — it is an HR fact on the employees row, and the whole
// permission model reads it.
// PUT /admin/me is gone — see AdminMeController. Changing the email address or
// phone number a login signs in with is done in User Management now, not from
// the account's own screen, so the endpoint is removed rather than left
// reachable by a request nothing in the app makes.
$router->post('/admin/me/password',                [AdminMeController::class, 'changePassword'],     'admin');

// §5.1 — the owner sets what the two manager roles may open. Bare 'admin' guard,
// and no StaffAccess path mapping, so no grant can reach this page itself.
$router->get('/admin/access-control',              [AdminAccessControlController::class, 'show'],    'admin');
$router->put('/admin/access-control/{role}',       [AdminAccessControlController::class, 'update'],  'admin');

// §5.1 / migration 138 — the same question asked of a PERSON. Same bare 'admin'
// guard and same absence from StaffAccess::PATH_MAP: a manager cannot reach the
// endpoint that decides what managers may reach.
$router->get('/admin/staff-access',                [AdminStaffAccessController::class, 'index'],     'admin');
// The ROLE matrix behind Access Control. Both literal segments precede the
// '{id}' routes below, or 'roles' would be read as a user id.
$router->get('/admin/staff-access/roles',          [AdminStaffAccessController::class, 'roleMatrix'],       'admin');
$router->put('/admin/staff-access/roles/{role}',   [AdminStaffAccessController::class, 'updateRoleMatrix'], 'admin');
$router->post('/admin/staff-access',               [AdminStaffAccessController::class, 'store'],     'admin');
$router->put('/admin/staff-access/{id}',           [AdminStaffAccessController::class, 'update'],    'admin');
$router->delete('/admin/staff-access/{id}',        [AdminStaffAccessController::class, 'destroy'],   'admin');

// The roles themselves. Mapped to the `employees` module in StaffAccess so the
// employee form's dropdown can be read by whoever fills that form; adding and
// removing re-assert owner inside the controller, because a role is a
// permission boundary rather than a piece of employee data.
$router->get('/admin/staff-roles',                 [AdminStaffRoleController::class, 'index'],       'admin');
$router->post('/admin/staff-roles',                [AdminStaffRoleController::class, 'store'],       'admin');
$router->delete('/admin/staff-roles/{key}',        [AdminStaffRoleController::class, 'destroy'],     'admin');


// ─── v2 §7.3 — stock issued to a technician, and returned ─────────────
// After the static /outstanding path above, so "outstanding" is never read as an id.

// Asset Purchases — the client's "precious materials" bill register.
// /summary before /{id} or "summary" is read as an id, the same first-match
// rule the stock-issue block above follows.

// ─── v2 §6.9 — purchase order / quote uploads on a PR ────────────────
// Phase-wise payment plan for a purchase (migration 165). The plan lives on its
// own table; settling a phase writes the real payment to the vendor ledger.
$router->post('/admin/mptv-purchase-requests/{id}/pay',                                [AdminMptvPurchaseRequestController::class, 'recordPayment'], 'admin');
$router->post('/admin/mptv-purchase-requests/{id}/payment-phases',                     [AdminMptvPurchaseRequestController::class, 'addPhase'],    'admin');
$router->post('/admin/mptv-purchase-requests/{id}/payment-phases/{phase_id}/settle',   [AdminMptvPurchaseRequestController::class, 'settlePhase'], 'admin');
$router->delete('/admin/mptv-purchase-requests/{id}/payment-phases/{phase_id}',        [AdminMptvPurchaseRequestController::class, 'deletePhase'], 'admin');
$router->get('/admin/mptv-purchase-requests/{id}/documents',                    [AdminMptvPurchaseRequestController::class, 'documents'],      'admin');
$router->post('/admin/mptv-purchase-requests/{id}/documents',                   [AdminMptvPurchaseRequestController::class, 'uploadDocument'], 'admin');
$router->delete('/admin/mptv-purchase-requests/{id}/documents/{attachment_id}', [AdminMptvPurchaseRequestController::class, 'deleteDocument'], 'admin');

// ─── v2 §10.4 — day-wise / month-wise service report ─────────────────

// ─── Vimala Vision ───────────────────────────────────────────────────
// Who may open an address is decided by its module: see PATH_MAP in helpers/StaffAccess.php.
require_once ROOT_PATH . '/controllers/admin/AdminPlanController.php';
require_once ROOT_PATH . '/controllers/admin/AdminListOptionController.php';
require_once ROOT_PATH . '/controllers/admin/AdminLookupController.php';
require_once ROOT_PATH . '/controllers/admin/AdminDashboardController.php';

$router->get('/admin/dashboard',                       [AdminDashboardController::class, 'index'], 'admin');
$router->get('/admin/lookup/{kind}',                   [AdminLookupController::class, 'index'], 'admin');
$router->get('/admin/options/{key}',                   [AdminListOptionController::class, 'words'], 'admin');
$router->get('/admin/lists',                           [AdminListOptionController::class, 'index'], 'admin');
$router->post('/admin/lists/{key}',                    [AdminListOptionController::class, 'store'], 'admin');
$router->put('/admin/lists/word/{id}',                 [AdminListOptionController::class, 'update'], 'admin');

// Customers and connections. There is no delete: customers are never deleted.
$router->get('/admin/customers',                       [AdminCustomerController::class, 'index'], 'admin');
$router->post('/admin/customers',                      [AdminCustomerController::class, 'store'], 'admin');
$router->get('/admin/customers/inactive',              [AdminCustomerController::class, 'inactive'], 'admin');
$router->get('/admin/customers/{id}',                  [AdminCustomerController::class, 'show'], 'admin');
$router->put('/admin/customers/{id}',                  [AdminCustomerController::class, 'update'], 'admin');
$router->post('/admin/customers/{id}/connections',     [AdminCustomerController::class, 'addConnection'], 'admin');
$router->put('/admin/connections/{id}',                [AdminCustomerController::class, 'updateConnection'], 'admin');
$router->post('/admin/connections/{id}/disconnect',    [AdminCustomerController::class, 'disconnect'], 'admin');
$router->post('/admin/connections/{id}/reconnect',     [AdminCustomerController::class, 'reconnect'], 'admin');

$router->get('/admin/plans',                           [AdminPlanController::class, 'index'], 'admin');
$router->post('/admin/plans',                          [AdminPlanController::class, 'store'], 'admin');
$router->get('/admin/plans/{id}',                      [AdminPlanController::class, 'show'], 'admin');
$router->put('/admin/plans/{id}',                      [AdminPlanController::class, 'update'], 'admin');

// Tickets
// The technician's phone, and collections
$router->get('/admin/tech/today', [AdminTechController::class, 'today'], 'admin');
$router->get('/admin/tech/done', [AdminTechController::class, 'done'], 'admin');
$router->get('/admin/tech/tickets/{id}', [AdminTechController::class, 'showTicket'], 'admin');
$router->post('/admin/tech/tickets/{id}/accept', [AdminTechController::class, 'accept'], 'admin');
$router->post('/admin/tech/tickets/{id}/photos', [AdminTechController::class, 'addPhoto'], 'admin');
$router->get('/admin/tech/tickets/{id}/photos/{photo_id}', [AdminTechController::class, 'photo'], 'admin');
$router->post('/admin/tech/tickets/{id}/finish', [AdminTechController::class, 'finish'], 'admin');
$router->get('/admin/tech/jobs/{id}', [AdminTechController::class, 'showJob'], 'admin');
$router->post('/admin/tech/jobs/{id}/install', [AdminTechController::class, 'install'], 'admin');
$router->get('/admin/tech/materials', [AdminTechController::class, 'materials'], 'admin');
$router->get('/admin/tech/items', [AdminTechController::class, 'items'], 'admin');
$router->post('/admin/tech/items/ask', [AdminTechController::class, 'askItems'], 'admin');
$router->get('/admin/tech/collect', [AdminTechController::class, 'collect'], 'admin');
$router->get('/admin/tech/collect/{id}', [AdminTechController::class, 'collectOpen'], 'admin');
$router->post('/admin/tech/collect/{id}', [AdminTechController::class, 'takePayment'], 'admin');
$router->get('/admin/tech/bills/{id}', [AdminTechController::class, 'bill'], 'admin');
$router->get('/admin/tech/attendance', [AdminTechController::class, 'attendance'], 'admin');
$router->post('/admin/tech/attendance/punch', [AdminTechController::class, 'punch'], 'admin');
$router->get('/admin/collections', [AdminCollectionController::class, 'index'], 'admin');
$router->post('/admin/collections', [AdminCollectionController::class, 'store'], 'admin');
$router->get('/admin/collections/open/{connection_id}', [AdminCollectionController::class, 'open'], 'admin');
$router->post('/admin/collections/months/{id}/remove', [AdminCollectionController::class, 'removeMonth'], 'admin');
$router->get('/admin/collections/{id}', [AdminCollectionController::class, 'show'], 'admin');
$router->post('/admin/collections/{id}/cancel', [AdminCollectionController::class, 'cancel'], 'admin');

// Due and expired, cash handover
$router->get('/admin/recharge-due', [AdminRechargeDueController::class, 'index'], 'admin');
$router->post('/admin/recharge-due/{id}/call', [AdminRechargeDueController::class, 'call'], 'admin');
$router->get('/admin/cash-handover', [AdminHandoverController::class, 'index'], 'admin');
$router->post('/admin/cash-handover', [AdminHandoverController::class, 'store'], 'admin');
$router->get('/admin/cash-handover/waiting/{employee_id}', [AdminHandoverController::class, 'waiting'], 'admin');
$router->get('/admin/cash-handover/{id}', [AdminHandoverController::class, 'show'], 'admin');
$router->post('/admin/cash-handover/{id}/cancel', [AdminHandoverController::class, 'cancel'], 'admin');

// New connections, shifting, daily upload, indents
$router->get('/admin/new-connections', [AdminConnectionJobController::class, 'index'], 'admin');
$router->post('/admin/new-connections', [AdminConnectionJobController::class, 'store'], 'admin');
$router->get('/admin/new-connections/{id}', [AdminConnectionJobController::class, 'show'], 'admin');
$router->get('/admin/new-connections/{id}/held', [AdminConnectionJobController::class, 'held'], 'admin');
$router->post('/admin/new-connections/{id}/allot', [AdminConnectionJobController::class, 'allot'], 'admin');
$router->post('/admin/new-connections/{id}/ask-materials', [AdminConnectionJobController::class, 'askMaterials'], 'admin');
$router->post('/admin/new-connections/{id}/have-materials', [AdminConnectionJobController::class, 'haveMaterials'], 'admin');
$router->post('/admin/new-connections/{id}/install', [AdminConnectionJobController::class, 'install'], 'admin');
$router->post('/admin/new-connections/{id}/cancel', [AdminConnectionJobController::class, 'cancel'], 'admin');
$router->post('/admin/new-connections/{id}/activate', [AdminConnectionJobController::class, 'activate'], 'admin');
$router->get('/admin/shifting', [AdminConnectionJobController::class, 'index'], 'admin');
$router->post('/admin/shifting', [AdminConnectionJobController::class, 'store'], 'admin');
$router->get('/admin/shifting/{id}', [AdminConnectionJobController::class, 'show'], 'admin');
$router->get('/admin/shifting/{id}/held', [AdminConnectionJobController::class, 'held'], 'admin');
$router->post('/admin/shifting/{id}/allot', [AdminConnectionJobController::class, 'allot'], 'admin');
$router->post('/admin/shifting/{id}/ask-materials', [AdminConnectionJobController::class, 'askMaterials'], 'admin');
$router->post('/admin/shifting/{id}/have-materials', [AdminConnectionJobController::class, 'haveMaterials'], 'admin');
$router->post('/admin/shifting/{id}/install', [AdminConnectionJobController::class, 'install'], 'admin');
$router->post('/admin/shifting/{id}/cancel', [AdminConnectionJobController::class, 'cancel'], 'admin');
$router->get('/admin/uploads', [AdminUploadController::class, 'index'], 'admin');
$router->post('/admin/uploads', [AdminUploadController::class, 'store'], 'admin');
$router->get('/admin/uploads/columns/{service}', [AdminUploadController::class, 'columns'], 'admin');
$router->get('/admin/uploads/{id}', [AdminUploadController::class, 'show'], 'admin');
$router->get('/admin/uploads/{id}/rows', [AdminUploadController::class, 'rows'], 'admin');
$router->put('/admin/uploads/{id}/rows/{row_id}', [AdminUploadController::class, 'updateRow'], 'admin');
$router->post('/admin/uploads/{id}/apply', [AdminUploadController::class, 'apply'], 'admin');
$router->post('/admin/uploads/{id}/undo', [AdminUploadController::class, 'undo'], 'admin');
$router->get('/admin/indents', [AdminIndentController::class, 'index'], 'admin');
$router->post('/admin/indents', [AdminIndentController::class, 'store'], 'admin');
$router->get('/admin/indents/held/{employee_id}', [AdminIndentController::class, 'held'], 'admin');
$router->get('/admin/indents/{id}', [AdminIndentController::class, 'show'], 'admin');
$router->post('/admin/indents/{id}/issue', [AdminIndentController::class, 'issue'], 'admin');
$router->post('/admin/indents/{id}/cancel', [AdminIndentController::class, 'cancel'], 'admin');
$router->post('/admin/indents/hand-back', [AdminIndentController::class, 'handBack'], 'admin');
$router->get('/admin/ticket-materials/pending', [AdminIndentController::class, 'pending'], 'admin');
$router->post('/admin/ticket-materials/{id}/approve', [AdminIndentController::class, 'approve'], 'admin');
$router->post('/admin/ticket-materials/{id}/reject', [AdminIndentController::class, 'reject'], 'admin');

$router->get('/admin/tickets',                         [AdminTicketController::class, 'index'], 'admin');
$router->post('/admin/tickets',                        [AdminTicketController::class, 'store'], 'admin');
$router->get('/admin/tickets/{id}',                    [AdminTicketController::class, 'show'], 'admin');
$router->put('/admin/tickets/{id}',                    [AdminTicketController::class, 'update'], 'admin');
$router->post('/admin/tickets/{id}/assign',            [AdminTicketController::class, 'assign'], 'admin');
$router->post('/admin/tickets/{id}/accept',            [AdminTicketController::class, 'accept'], 'admin');
$router->post('/admin/tickets/{id}/finish',            [AdminTicketController::class, 'finish'], 'admin');
$router->get('/admin/tickets/{id}/held', [AdminTicketController::class, 'held'], 'admin');
$router->post('/admin/tickets/{id}/ask-items', [AdminTicketController::class, 'askItems'], 'admin');
$router->post('/admin/tickets/{id}/close',             [AdminTicketController::class, 'close'], 'admin');
$router->post('/admin/tickets/{id}/reopen',            [AdminTicketController::class, 'reopen'], 'admin');
$router->post('/admin/tickets/{id}/cancel',            [AdminTicketController::class, 'cancel'], 'admin');
$router->post('/admin/tickets/{id}/notes',             [AdminTicketController::class, 'addNote'], 'admin');
$router->post('/admin/tickets/{id}/photos',            [AdminTicketController::class, 'addPhoto'], 'admin');
$router->get('/admin/tickets/{id}/photos/{photo_id}',  [AdminTicketController::class, 'photo'], 'admin');

// ─── Accounts, messages, photo clean-up ──────────────────────────────
foreach (['Books', 'Shares', 'Gst', 'Messages', 'PhotoCleanup'] as $_h) require_once ROOT_PATH . "/helpers/$_h.php";
foreach (['CashBank', 'Expense', 'OtherIncome', 'ProviderShare', 'SupplierPayment', 'Gst', 'ProfitLoss', 'Message', 'PhotoCleanup'] as $_h) require_once ROOT_PATH . "/controllers/admin/Admin{$_h}Controller.php";
unset($_h);
$router->get('/admin/cash-bank',                       [AdminCashBankController::class, 'index'], 'admin');
$router->get('/admin/cash-bank/setup',                 [AdminCashBankController::class, 'setup'], 'admin');
$router->put('/admin/cash-bank/methods',               [AdminCashBankController::class, 'saveMethods'], 'admin');
$router->post('/admin/cash-bank/accounts',             [AdminCashBankController::class, 'storeAccount'], 'admin');
$router->put('/admin/cash-bank/accounts/{id}',         [AdminCashBankController::class, 'updateAccount'], 'admin');
$router->post('/admin/cash-bank/transfers',            [AdminCashBankController::class, 'storeTransfer'], 'admin');
$router->post('/admin/cash-bank/transfers/{id}/cancel', [AdminCashBankController::class, 'cancelTransfer'], 'admin');
// "Paid from" and "Received in" on each form: under the form's own address, so its own permission opens it.
foreach (['cash-bank', 'expenses', 'other-income', 'provider-share', 'supplier-payments'] as $_page) $router->get("/admin/$_page/accounts", [AdminCashBankController::class, 'options'], 'admin');
unset($_page);
$router->get('/admin/expenses',                        [AdminExpenseController::class, 'index'], 'admin');
$router->post('/admin/expenses',                       [AdminExpenseController::class, 'store'], 'admin');
$router->get('/admin/expenses/{id}',                   [AdminExpenseController::class, 'show'], 'admin');
$router->put('/admin/expenses/{id}',                   [AdminExpenseController::class, 'update'], 'admin');
$router->post('/admin/expenses/{id}/cancel',           [AdminExpenseController::class, 'cancel'], 'admin');
$router->post('/admin/expenses/{id}/photos',           [AdminExpenseController::class, 'addPhoto'], 'admin');
$router->get('/admin/expenses/{id}/photos/{photo_id}', [AdminExpenseController::class, 'photo'], 'admin');
$router->get('/admin/other-income',                    [AdminOtherIncomeController::class, 'index'], 'admin');
$router->post('/admin/other-income',                   [AdminOtherIncomeController::class, 'store'], 'admin');
$router->get('/admin/other-income/{id}',               [AdminOtherIncomeController::class, 'show'], 'admin');
$router->put('/admin/other-income/{id}',               [AdminOtherIncomeController::class, 'update'], 'admin');
$router->post('/admin/other-income/{id}/cancel',       [AdminOtherIncomeController::class, 'cancel'], 'admin');
$router->get('/admin/provider-share',                  [AdminProviderShareController::class, 'index'], 'admin');
$router->post('/admin/provider-share/shares',          [AdminProviderShareController::class, 'storeShare'], 'admin');
$router->post('/admin/provider-share/shares/{id}/cancel', [AdminProviderShareController::class, 'cancelShare'], 'admin');
$router->get('/admin/provider-share/payments',         [AdminProviderShareController::class, 'payments'], 'admin');
$router->post('/admin/provider-share/payments',        [AdminProviderShareController::class, 'storePayment'], 'admin');
$router->post('/admin/provider-share/payments/{id}/cancel', [AdminProviderShareController::class, 'cancelPayment'], 'admin');
$router->get('/admin/supplier-payments',               [AdminSupplierPaymentController::class, 'index'], 'admin');
$router->post('/admin/supplier-payments',              [AdminSupplierPaymentController::class, 'store'], 'admin');
$router->get('/admin/supplier-payments/to-pay',        [AdminSupplierPaymentController::class, 'toPay'], 'admin');
$router->get('/admin/supplier-payments/supplier/{id}', [AdminSupplierPaymentController::class, 'supplier'], 'admin');
$router->post('/admin/supplier-payments/{id}/cancel',  [AdminSupplierPaymentController::class, 'cancel'], 'admin');
$router->get('/admin/gst',                             [AdminGstController::class, 'index'], 'admin');
$router->get('/admin/gst/months',                      [AdminGstController::class, 'months'], 'admin');
$router->get('/admin/profit-loss',                     [AdminProfitLossController::class, 'index'], 'admin');
$router->get('/admin/messages',                        [AdminMessageController::class, 'index'], 'admin');
$router->post('/admin/messages',                       [AdminMessageController::class, 'store'], 'admin');
$router->get('/admin/messages/setup',                  [AdminMessageController::class, 'setup'], 'admin');
$router->get('/admin/messages/count',                  [AdminMessageController::class, 'count'], 'admin');
$router->get('/admin/messages/{id}',                   [AdminMessageController::class, 'show'], 'admin');
$router->get('/admin/messages/{id}/people',            [AdminMessageController::class, 'people'], 'admin');
$router->post('/admin/messages/{id}/send',             [AdminMessageController::class, 'resend'], 'admin');
$router->get('/admin/photo-cleanup',                   [AdminPhotoCleanupController::class, 'index'], 'admin');
$router->get('/admin/photo-cleanup/download',          [AdminPhotoCleanupController::class, 'download'], 'admin');
$router->post('/admin/photo-cleanup',                  [AdminPhotoCleanupController::class, 'run'], 'admin');

// A save that carries a request key it has used before gets its first answer
// back instead of running twice (helpers/RequestKeys.php, migration 206).
$_rkRequest = new Request();
RequestKeys::begin($requestMethod, $_rkRequest->path(), $_rkRequest->bearerToken());
unset($_rkRequest);

// Dispatch
$router->dispatch();
