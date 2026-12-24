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
// MP TV block further down.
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
// There is no public registration: MP TV logins are staff logins, created by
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

// ─── MP TV controllers ───────────────────────────────────────────────────────
require_once ROOT_PATH . '/controllers/admin/AdminCustomerController.php';
require_once ROOT_PATH . '/controllers/admin/AdminMachineController.php';
require_once ROOT_PATH . '/controllers/admin/AdminTicketController.php';
require_once ROOT_PATH . '/controllers/admin/AdminWebPushController.php';
require_once ROOT_PATH . '/controllers/admin/AdminProductsController.php';
require_once ROOT_PATH . '/controllers/admin/AdminAttendanceLogController.php';

// ─── MP TV — require helpers, middleware and controllers ─────────────────────
require_once ROOT_PATH . '/helpers/Mptv.php';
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
require_once ROOT_PATH . '/helpers/Wallet.php';
require_once ROOT_PATH . '/helpers/OperatorLedger.php';
require_once ROOT_PATH . '/helpers/VendorLedger.php';
// Filing documents against a record — the same four operations for operators,
// vehicles and employees. Required before the controllers that construct it.
require_once ROOT_PATH . '/helpers/EntityDocuments.php';
require_once ROOT_PATH . '/controllers/admin/AdminAttendanceBoundaryController.php';
require_once ROOT_PATH . '/controllers/admin/AdminHubController.php';
require_once ROOT_PATH . '/controllers/admin/AdminTrunkLinkController.php';
require_once ROOT_PATH . '/controllers/admin/AdminOperatorController.php';
require_once ROOT_PATH . '/controllers/admin/AdminGeoController.php';
require_once ROOT_PATH . '/controllers/admin/AdminMachineMovementController.php';
require_once ROOT_PATH . '/controllers/admin/AdminRechargeController.php';
require_once ROOT_PATH . '/controllers/admin/AdminRechargePlanController.php';
require_once ROOT_PATH . '/controllers/admin/AdminWalletController.php';
require_once ROOT_PATH . '/controllers/admin/AdminTicketMaterialController.php';
require_once ROOT_PATH . '/controllers/admin/AdminMptvVendorController.php';
require_once ROOT_PATH . '/controllers/admin/AdminMptvPurchaseRequestController.php';
require_once ROOT_PATH . '/controllers/admin/AdminMptvReportsController.php';
require_once ROOT_PATH . '/controllers/admin/AdminMptvDashboardController.php';
require_once ROOT_PATH . '/controllers/admin/AdminGlobalSearchController.php';
require_once ROOT_PATH . '/controllers/admin/AdminMeController.php';
require_once ROOT_PATH . '/controllers/admin/AdminAccessControlController.php';
require_once ROOT_PATH . '/controllers/admin/AdminInventoryDashboardController.php';
require_once ROOT_PATH . '/controllers/admin/AdminInventoryItemController.php';
require_once ROOT_PATH . '/controllers/admin/AdminMptvGoodsReceiptController.php';
require_once ROOT_PATH . '/controllers/admin/AdminMptvSaleController.php';
require_once ROOT_PATH . '/controllers/admin/AdminOperatorDuesController.php';
require_once ROOT_PATH . '/controllers/admin/AdminMptvServiceController.php';
require_once ROOT_PATH . '/controllers/admin/AdminStaffAccessController.php';
require_once ROOT_PATH . '/controllers/admin/AdminStaffRoleController.php';
require_once ROOT_PATH . '/controllers/admin/AdminHrAttendanceController.php';
// ─── MP TV v2 ────────────────────────────────────────────────────────────────
require_once ROOT_PATH . '/controllers/admin/AdminVehicleController.php';
require_once ROOT_PATH . '/controllers/admin/AdminPatrolController.php';
require_once ROOT_PATH . '/controllers/admin/AdminStockIssueController.php';
require_once ROOT_PATH . '/controllers/admin/AdminAssetPurchaseController.php';

// ─── MP TV routes ────────────────────────────────────────────────────────────

$router->get('/admin/customers',                   [AdminCustomerController::class, 'index'],   'admin:executive_manager,report_manager,field_technician');
$router->post('/admin/customers',                  [AdminCustomerController::class, 'store'],   'admin');
$router->get('/admin/customers/facets',            [AdminCustomerController::class, 'facets'],  'admin:executive_manager,report_manager,field_technician');
$router->get('/admin/customers/{id}',              [AdminCustomerController::class, 'show'],    'admin:executive_manager,report_manager,field_technician');
$router->put('/admin/customers/{id}',              [AdminCustomerController::class, 'update'],  'admin');
$router->delete('/admin/customers/{id}',           [AdminCustomerController::class, 'destroy'], 'admin');

$router->get('/admin/employees',                   [AdminEmployeeController::class, 'index'],   'admin:executive_manager');
$router->post('/admin/employees',                  [AdminEmployeeController::class, 'store'],   'admin');
// Above {id}: a literal segment must be matched before the wildcard.
$router->get('/admin/employees/{id}/documents',                     [AdminEmployeeController::class, 'documents'],      'admin:executive_manager,report_manager');
$router->post('/admin/employees/{id}/documents',                    [AdminEmployeeController::class, 'uploadDocument'], 'admin:executive_manager');
$router->get('/admin/employees/{id}/documents/{attachment_id}/file', [AdminEmployeeController::class, 'documentFile'],  'admin:executive_manager,report_manager');
$router->delete('/admin/employees/{id}/documents/{attachment_id}',  [AdminEmployeeController::class, 'deleteDocument'], 'admin');
$router->get('/admin/employees/{id}',              [AdminEmployeeController::class, 'show'],    'admin:executive_manager');
$router->put('/admin/employees/{id}',              [AdminEmployeeController::class, 'update'],  'admin');
// Registered above the {id} route: this router is first-match-wins, unlike
// the React one, which ranks static segments over dynamic ones.
$router->delete('/admin/employees/{id}/permanent', [AdminEmployeeController::class, 'purge'],   'admin');
$router->delete('/admin/employees/{id}',           [AdminEmployeeController::class, 'destroy'], 'admin');

$router->get('/admin/machines',                    [AdminMachineController::class, 'index'],   'admin:executive_manager,field_technician');
$router->post('/admin/machines',                   [AdminMachineController::class, 'store'],   'admin');
// Manual stock receipt is an item + quantity operation, not a second item form.
$router->post('/admin/machines/manual-stock',      [AdminMachineController::class, 'storeManualStock'], 'admin');
// Bulk serial upload pre-check — the same roles that can receive goods.
$router->post('/admin/machines/serials/check',     [AdminMachineController::class, 'checkSerials'], 'admin:executive_manager');
// MP TV §6.1/§6.4 — static path MUST come before /admin/machines/{id}
$router->get('/admin/machines/alerts',             [AdminMachineController::class, 'alerts'],  'admin:executive_manager,report_manager');
// Old stock — boxes handed back (box adjustments, service) held off the shelf.
$router->get('/admin/machines/old-stock',          [AdminMachineController::class, 'oldStock'], 'admin:executive_manager');
$router->post('/admin/machines/{id}/hub',          [AdminMachineController::class, 'assignHub'], 'admin:executive_manager');
$router->get('/admin/machines/{id}/maintenance',   [AdminMachineController::class, 'maintenanceHistory'], 'admin:executive_manager,report_manager,field_technician');
$router->post('/admin/machines/{id}/maintenance',  [AdminMachineController::class, 'recordMaintenance'], 'admin:executive_manager');
$router->get('/admin/machines/{id}',               [AdminMachineController::class, 'show'],    'admin:executive_manager,field_technician');
$router->put('/admin/machines/{id}',               [AdminMachineController::class, 'update'],  'admin');
$router->delete('/admin/machines/{id}',            [AdminMachineController::class, 'destroy'], 'admin');

$router->get('/admin/tickets',                     [AdminTicketController::class, 'index'],    'admin:executive_manager,report_manager,field_technician');
$router->post('/admin/tickets',                    [AdminTicketController::class, 'store'],    'admin:executive_manager,field_technician');
// Installed technician PWAs register their browser push endpoint here. The
// controller re-checks ownership, so a staff token cannot subscribe another
// technician's device.
$router->get('/admin/web-push/public-key',         [AdminWebPushController::class, 'publicKey'], 'admin:field_technician');
$router->post('/admin/web-push/subscriptions',     [AdminWebPushController::class, 'subscribe'], 'admin:field_technician');
$router->delete('/admin/web-push/subscriptions',   [AdminWebPushController::class, 'unsubscribe'], 'admin:field_technician');
// Sends a real push to the CALLER'S OWN handsets. It is the only thing that can
// prove the VAPID pair, the stored endpoint, the vendor's push service and the
// phone's own notification setting all work — they fail silently and identically.
$router->post('/admin/web-push/test',              [AdminWebPushController::class, 'selfTest'], 'admin:field_technician');
// MP TV §2.5/§4.2 — static paths MUST come before /admin/tickets/{id}
$router->get('/admin/tickets/pending-followup',    [AdminTicketController::class, 'pendingFollowup'], 'admin:executive_manager,report_manager');
$router->post('/admin/tickets/run-escalations',    [AdminTicketController::class, 'runEscalations'],  'admin:executive_manager,report_manager');
// Migration 135 — the technician's accept step and the L2/L3 escalation queue.
// `escalated` is a STATIC path, so it is registered above /admin/tickets/{id};
// below it, "escalated" would be captured as an id and never reach the queue.
$router->get('/admin/tickets/escalated',           [AdminTicketController::class, 'escalationQueue'], 'admin:executive_manager,report_manager,field_technician');
// The polling feed behind every live ticket screen. Static, so it sits above
// /admin/tickets/{id} for the same reason `escalated` does. Same audience as
// the list it keeps current — the controller scopes a technician to their own.
$router->get('/admin/tickets/changes',             [AdminTicketController::class, 'changes'],         'admin:executive_manager,report_manager,field_technician');

// ─── MP TV — material used on a job (migration 157) ──────────────────────────
// The desk's cross-ticket queue is a STATIC path, so it is registered before
// anything shaped like /admin/tickets/{id} could swallow it. Nothing here moves
// stock except approve(); the controller explains why at length.
$router->get('/admin/ticket-materials/pending',    [AdminTicketMaterialController::class, 'pending'],  'admin:executive_manager,report_manager');
// The inventory manager's approve / send back, by line (migration 208).
$router->post('/admin/ticket-materials/{material_id}/approve', [AdminTicketMaterialController::class, 'approveById'], 'admin:executive_manager');
$router->post('/admin/ticket-materials/{material_id}/reject',  [AdminTicketMaterialController::class, 'rejectById'],  'admin:executive_manager');
$router->get('/admin/tickets/{id}/materials',      [AdminTicketMaterialController::class, 'index'],    'admin:executive_manager,report_manager,field_technician');
$router->post('/admin/tickets/{id}/materials',     [AdminTicketMaterialController::class, 'store'],    'admin:executive_manager,field_technician');
$router->delete('/admin/tickets/{id}/materials/{material_id}',         [AdminTicketMaterialController::class, 'destroy'], 'admin:executive_manager,field_technician');
$router->post('/admin/tickets/{id}/materials/{material_id}/approve',   [AdminTicketMaterialController::class, 'approve'], 'admin:executive_manager');
$router->post('/admin/tickets/{id}/materials/{material_id}/reject',    [AdminTicketMaterialController::class, 'reject'],  'admin:executive_manager');
// The verb matrix is the real gate here: `accept` belongs to field_technician
// alone and the controller re-checks that the ticket is that technician's own,
// so the route list only has to let the technician reach it.
$router->post('/admin/tickets/{id}/accept',        [AdminTicketController::class, 'accept'],          'admin:executive_manager,field_technician');
// The technician's whole second action: photo + GPS + defect category in one
// call, which also resolves the ticket. Replaces the check-in / upload /
// check-out / resolve chain the portal used to walk through.
$router->post('/admin/tickets/{id}/complete',      [AdminTicketController::class, 'completeWithPhoto'], 'admin:executive_manager,field_technician');
$router->get('/admin/tickets/{id}/notes',          [AdminTicketController::class, 'notes'],    'admin:executive_manager,report_manager,field_technician');
$router->post('/admin/tickets/{id}/notes',         [AdminTicketController::class, 'addNote'],  'admin:executive_manager,field_technician');
$router->post('/admin/tickets/{id}/view',          [AdminTicketController::class, 'markViewed'],       'admin:executive_manager,field_technician');
$router->post('/admin/tickets/{id}/followup',      [AdminTicketController::class, 'startFollowup'],    'admin:executive_manager,report_manager');
$router->get('/admin/tickets/{id}/suggest-technician', [AdminTicketController::class, 'suggestTechnician'], 'admin:executive_manager');
$router->get('/admin/tickets/{id}',                [AdminTicketController::class, 'show'],     'admin:executive_manager,report_manager,field_technician');
$router->put('/admin/tickets/{id}',                [AdminTicketController::class, 'update'],   'admin:executive_manager,field_technician');
$router->delete('/admin/tickets/{id}',             [AdminTicketController::class, 'destroy'],  'admin');


$router->get('/admin/products',                    [AdminProductsController::class, 'index'],   'admin');
$router->post('/admin/products',                   [AdminProductsController::class, 'store'],   'admin');
$router->get('/admin/products/{id}',               [AdminProductsController::class, 'show'],    'admin');
$router->put('/admin/products/{id}',               [AdminProductsController::class, 'update'],  'admin');
$router->delete('/admin/products/{id}',            [AdminProductsController::class, 'destroy'], 'admin');

// Item-level lifecycle actions are above no wildcard on this prefix, but kept
// together so the unified Items page changes a grouped definition atomically.
$router->put('/admin/inventory/items/status',       [AdminInventoryItemController::class, 'setActive'], 'admin');
$router->delete('/admin/inventory/items',           [AdminInventoryItemController::class, 'destroy'],   'admin');

$router->get('/admin/attendance',                  [AdminAttendanceLogController::class, 'index'],    'admin:executive_manager,report_manager,field_technician');
$router->get('/admin/attendance/open',             [AdminAttendanceLogController::class, 'open'],     'admin:executive_manager,field_technician');
$router->post('/admin/attendance/check-in',        [AdminAttendanceLogController::class, 'checkIn'],  'admin:executive_manager,field_technician');
$router->post('/admin/attendance/check-out',       [AdminAttendanceLogController::class, 'checkOut'], 'admin:executive_manager,field_technician');
$router->post('/admin/attendance/manual',          [AdminAttendanceLogController::class, 'manual'],   'admin');
$router->post('/admin/attendance/{id}/proof',      [AdminAttendanceLogController::class, 'uploadProof'], 'admin:executive_manager,field_technician');
$router->get('/admin/attendance/{id}/proof',       [AdminAttendanceLogController::class, 'proof'],       'admin:executive_manager,report_manager,field_technician');
// Migration 137 — the office accepts or sends back the proof photo, from the
// ticket. field_technician is deliberately absent: the controller refuses a
// technician outright, and the route should not imply otherwise.
$router->post('/admin/attendance/{id}/proof/approve', [AdminAttendanceLogController::class, 'approveProof'], 'admin:executive_manager,report_manager');
// Last GET on this prefix: /open and /{id}/proof are longer paths and must be
// tried before a bare {id} can swallow them. Kept last for that reason — the
// proof/approve POST above is a longer path on a different verb, so it is safe
// above it and would be shadowed nowhere.
$router->get('/admin/attendance/{id}',             [AdminAttendanceLogController::class, 'show'],     'admin:executive_manager,report_manager,field_technician');
$router->put('/admin/attendance/{id}',             [AdminAttendanceLogController::class, 'update'],   'admin');

// ─── MP TV — Hubs (req.md §9) ────────────────────────────────────────────────
// Static paths registered before /{id} so /map and /nearest win the match.
$router->get('/admin/hubs',                        [AdminHubController::class, 'index'],    'admin:executive_manager,report_manager,field_technician');
$router->get('/admin/hubs/map',                    [AdminHubController::class, 'map'],      'admin:executive_manager,report_manager,field_technician');
$router->get('/admin/hubs/nearest',                [AdminHubController::class, 'nearest'],  'admin:executive_manager,field_technician');
$router->post('/admin/hubs',                       [AdminHubController::class, 'store'],    'admin');
$router->get('/admin/hubs/{id}',                   [AdminHubController::class, 'show'],     'admin:executive_manager,report_manager,field_technician');
$router->put('/admin/hubs/{id}',                   [AdminHubController::class, 'update'],   'admin');
$router->delete('/admin/hubs/{id}',                [AdminHubController::class, 'destroy'],  'admin');

// Trunk links — the named fibre runs between hubs (migration 166). Read is open
// to the roles that raise faults, since the picker on a ticket reads this list;
// maintaining the master follows the same rule as hubs.
$router->get('/admin/mptv-trunk-links',            [AdminTrunkLinkController::class, 'index'],   'admin:executive_manager,report_manager,field_technician');
$router->post('/admin/mptv-trunk-links',           [AdminTrunkLinkController::class, 'store'],   'admin');
// Above /{id} deliberately: the router is first-match-wins, and registered
// below it "facets" would be read as an id and 404.
$router->get('/admin/mptv-trunk-links/facets',     [AdminTrunkLinkController::class, 'facets'],  'admin:executive_manager,report_manager,field_technician');
$router->get('/admin/mptv-trunk-links/{id}',       [AdminTrunkLinkController::class, 'show'],    'admin:executive_manager,report_manager,field_technician');
$router->put('/admin/mptv-trunk-links/{id}',       [AdminTrunkLinkController::class, 'update'],  'admin');
$router->delete('/admin/mptv-trunk-links/{id}',    [AdminTrunkLinkController::class, 'destroy'], 'admin');

// ─── MP TV — Operators (req.md §1) ───────────────────────────────────────────
// Resolving a shortened Maps link. Any signed-in admin may: it only
// follows a Google redirect and hands back where it lands.
$router->get('/admin/geo/resolve',                 [AdminGeoController::class, 'resolve'],        'admin:executive_manager,report_manager');
$router->get('/admin/operators',                   [AdminOperatorController::class, 'index'],     'admin:executive_manager,report_manager');
$router->post('/admin/operators',                  [AdminOperatorController::class, 'store'],     'admin');
$router->get('/admin/operators/facets',            [AdminOperatorController::class, 'facets'],    'admin:executive_manager,report_manager');
$router->get('/admin/operators/{id}',              [AdminOperatorController::class, 'show'],      'admin:executive_manager,report_manager');
$router->put('/admin/operators/{id}',              [AdminOperatorController::class, 'update'],    'admin');
$router->delete('/admin/operators/{id}',           [AdminOperatorController::class, 'destroy'],   'admin');

// ─── MP TV — Machine movements (req.md §6.5) ─────────────────────────────────
$router->get('/admin/machine-movements',             [AdminMachineMovementController::class, 'index'],       'admin:executive_manager,field_technician');
$router->get('/admin/machine-movements/outstanding', [AdminMachineMovementController::class, 'outstanding'], 'admin:executive_manager,field_technician');
// After /outstanding, so that static path is never captured as an id.
$router->get('/admin/machine-movements/{id}',        [AdminMachineMovementController::class, 'show'],        'admin:executive_manager,field_technician');
$router->post('/admin/machine-movements',            [AdminMachineMovementController::class, 'store'],       'admin:executive_manager,field_technician');
$router->delete('/admin/machine-movements/{id}',     [AdminMachineMovementController::class, 'destroy'],     'admin');

// ─── MP TV — Recharge (req.md §8) ────────────────────────────────────────────
// Recharge plans — the name+amount a customer subscribes to. Registered before
// /admin/recharges so the distinct prefix is unambiguous.
$router->get('/admin/recharge-plans',              [AdminRechargePlanController::class, 'index'],   'admin:executive_manager,report_manager');
$router->post('/admin/recharge-plans',             [AdminRechargePlanController::class, 'store'],   'admin:executive_manager');
$router->put('/admin/recharge-plans/{id}',         [AdminRechargePlanController::class, 'update'],  'admin:executive_manager');
$router->delete('/admin/recharge-plans/{id}',      [AdminRechargePlanController::class, 'destroy'], 'admin:executive_manager');
// The single company wallet — top-up and read; recharges draw it down on their own.
$router->get('/admin/wallet',                      [AdminWalletController::class, 'index'],         'admin:executive_manager,report_manager');
$router->get('/admin/wallet/transactions',         [AdminWalletController::class, 'transactions'],  'admin:executive_manager,report_manager');
$router->post('/admin/wallet/topup',               [AdminWalletController::class, 'topup'],         'admin:executive_manager');
$router->get('/admin/recharges',                   [AdminRechargeController::class, 'index'],     'admin:executive_manager,report_manager');
$router->get('/admin/recharges/follow-up',         [AdminRechargeController::class, 'followUp'],  'admin:executive_manager,report_manager');
$router->get('/admin/recharges/summary',           [AdminRechargeController::class, 'summary'],   'admin:executive_manager,report_manager');
$router->post('/admin/recharges',                  [AdminRechargeController::class, 'store'],     'admin:executive_manager');
$router->get('/admin/recharges/{id}',              [AdminRechargeController::class, 'show'],      'admin:executive_manager,report_manager');
$router->put('/admin/recharges/{id}',              [AdminRechargeController::class, 'update'],    'admin:executive_manager');
$router->delete('/admin/recharges/{id}',           [AdminRechargeController::class, 'destroy'],   'admin');

// ─── MP TV — Vendors (migration 156) ─────────────────────────────────────────
// Who MP TV buys from, and what is still owed to them. `/entries` is a longer
// path on POST than the collection, so the two cannot shadow each other.
$router->get('/admin/mptv-vendors',                [AdminMptvVendorController::class, 'index'],      'admin:executive_manager,report_manager');
$router->post('/admin/mptv-vendors',               [AdminMptvVendorController::class, 'store'],      'admin:executive_manager');
$router->post('/admin/mptv-vendors/{id}/entries',  [AdminMptvVendorController::class, 'storeEntry'], 'admin:executive_manager');
$router->get('/admin/mptv-vendors/{id}',           [AdminMptvVendorController::class, 'show'],       'admin:executive_manager,report_manager');
$router->put('/admin/mptv-vendors/{id}',           [AdminMptvVendorController::class, 'update'],     'admin:executive_manager');
$router->delete('/admin/mptv-vendors/{id}',        [AdminMptvVendorController::class, 'destroy'],    'admin');

// ─── MP TV — Purchase requests (req.md §6.8) ─────────────────────────────────
$router->get('/admin/mptv-purchase-requests',            [AdminMptvPurchaseRequestController::class, 'index'],        'admin:executive_manager,field_technician');
$router->post('/admin/mptv-purchase-requests',           [AdminMptvPurchaseRequestController::class, 'store'],        'admin:executive_manager,field_technician');
$router->post('/admin/mptv-purchase-requests/{id}/status',[AdminMptvPurchaseRequestController::class, 'updateStatus'], 'admin');
$router->get('/admin/mptv-purchase-requests/{id}',       [AdminMptvPurchaseRequestController::class, 'show'],         'admin:executive_manager,field_technician');
$router->put('/admin/mptv-purchase-requests/{id}',       [AdminMptvPurchaseRequestController::class, 'update'],       'admin');
$router->delete('/admin/mptv-purchase-requests/{id}',    [AdminMptvPurchaseRequestController::class, 'destroy'],      'admin');

// ─── MP TV — Purchase orders (migration 207) ─────────────────────────────────
// The same records, at the stage after a request is confirmed — under their
// own prefix so their own grant (StaffAccess: purchase_orders) decides who may
// confirm, send back, send to the vendor, receive and pay. Static paths first.
$router->get('/admin/mptv-purchase-orders',               [AdminMptvPurchaseRequestController::class, 'indexOrders'], 'admin:executive_manager,field_technician');
$router->post('/admin/mptv-purchase-orders',              [AdminMptvPurchaseRequestController::class, 'storeOrder'],  'admin:executive_manager');
$router->post('/admin/mptv-purchase-orders/{id}/confirm', [AdminMptvPurchaseRequestController::class, 'confirm'],     'admin');
$router->post('/admin/mptv-purchase-orders/{id}/reject',  [AdminMptvPurchaseRequestController::class, 'rejectOrder'], 'admin');
$router->post('/admin/mptv-purchase-orders/{id}/send',    [AdminMptvPurchaseRequestController::class, 'markSent'],    'admin');
$router->get('/admin/mptv-purchase-orders/{id}',          [AdminMptvPurchaseRequestController::class, 'show'],        'admin:executive_manager,field_technician');
$router->put('/admin/mptv-purchase-orders/{id}',          [AdminMptvPurchaseRequestController::class, 'updateOrder'], 'admin');
$router->post('/admin/mptv-purchase-orders/{id}/pay',                              [AdminMptvPurchaseRequestController::class, 'recordPayment'],  'admin:executive_manager');
$router->post('/admin/mptv-purchase-orders/{id}/payment-phases',                   [AdminMptvPurchaseRequestController::class, 'addPhase'],       'admin:executive_manager');
$router->post('/admin/mptv-purchase-orders/{id}/payment-phases/{phase_id}/settle', [AdminMptvPurchaseRequestController::class, 'settlePhase'],    'admin:executive_manager');
$router->delete('/admin/mptv-purchase-orders/{id}/payment-phases/{phase_id}',      [AdminMptvPurchaseRequestController::class, 'deletePhase'],    'admin:executive_manager');
$router->get('/admin/mptv-purchase-orders/{id}/documents',                         [AdminMptvPurchaseRequestController::class, 'documents'],      'admin:executive_manager,field_technician');
$router->post('/admin/mptv-purchase-orders/{id}/documents',                        [AdminMptvPurchaseRequestController::class, 'uploadDocument'], 'admin:executive_manager');
$router->delete('/admin/mptv-purchase-orders/{id}/documents/{attachment_id}',      [AdminMptvPurchaseRequestController::class, 'deleteDocument'], 'admin');

// ─── Goods receipts — one document per delivery (migration 141) ──────────────
// Replaces POST /admin/mptv-purchase-requests/{id}/receive, which received a
// whole purchase in one call and could not express "two of the eight lines
// turned up". Static paths first, as everywhere else in this file.
// The path carries the mptv- prefix for the same reason the class does: the
// template already owns /admin/goods-receipts (line ~486) against its own
// purchase-order GRN tables, and this router is first-match-wins.
$router->post('/admin/mptv-goods-receipts/{id}/void', [AdminMptvGoodsReceiptController::class, 'void'],  'admin');
$router->get('/admin/mptv-goods-receipts',            [AdminMptvGoodsReceiptController::class, 'index'], 'admin:executive_manager,field_technician');
$router->post('/admin/mptv-goods-receipts',           [AdminMptvGoodsReceiptController::class, 'store'], 'admin:executive_manager');
$router->get('/admin/mptv-goods-receipts/{id}',       [AdminMptvGoodsReceiptController::class, 'show'],  'admin:executive_manager,field_technician');

// ── Sales (migration 147) — an ONT or a box going to an operator ────────────
// The literal /void path is declared BEFORE /{id}, because this router is
// first-match-wins and {id} would otherwise swallow it.
$router->post('/admin/mptv-sales/{id}/void',    [AdminMptvSaleController::class, 'void'],    'admin');
$router->post('/admin/mptv-sales/{id}/confirm', [AdminMptvSaleController::class, 'confirm'], 'admin:executive_manager');
$router->post('/admin/mptv-sales/{id}/invoice', [AdminMptvSaleController::class, 'invoice'], 'admin:executive_manager');
$router->post('/admin/mptv-sales/{id}/close',   [AdminMptvSaleController::class, 'close'],   'admin:executive_manager');
// One step back down the pipeline. Confirmed -> draft puts the stock back, so
// it is the same audience as confirm, not a wider one.
$router->post('/admin/mptv-sales/{id}/revert',  [AdminMptvSaleController::class, 'revert'],  'admin:executive_manager');
// Registered above the {id} routes for the same reason /void is: a literal
// segment has to be matched before the wildcard that would swallow it.
$router->post('/admin/mptv-sales/{id}/payments', [AdminMptvSaleController::class, 'addPayment'],    'admin:executive_manager');
$router->delete('/admin/mptv-sales/{id}/payments/{paymentId}', [AdminMptvSaleController::class, 'removePayment'], 'admin:executive_manager');
$router->get('/admin/mptv-sales',            [AdminMptvSaleController::class, 'index'], 'admin:executive_manager');
$router->post('/admin/mptv-sales',           [AdminMptvSaleController::class, 'store'], 'admin:executive_manager');
$router->put('/admin/mptv-sales/{id}',       [AdminMptvSaleController::class, 'update'], 'admin:executive_manager');
$router->get('/admin/mptv-sales/{id}',       [AdminMptvSaleController::class, 'show'],  'admin:executive_manager');

// ── What operators owe, and the box swaps behind it (migration 148) ─────────
$router->post('/admin/operator-dues/{id}/entries', [AdminOperatorDuesController::class, 'storeEntry'], 'admin');
$router->get('/admin/operator-dues',               [AdminOperatorDuesController::class, 'index'],      'admin:executive_manager');
$router->get('/admin/operator-dues/{id}',          [AdminOperatorDuesController::class, 'show'],       'admin:executive_manager');
$router->get('/admin/box-replacements',            [AdminOperatorDuesController::class, 'replacements'],     'admin:executive_manager');
$router->post('/admin/box-replacements',           [AdminOperatorDuesController::class, 'storeReplacement'], 'admin:executive_manager');

// ─── Returns & Service (migration 204) — a sold unit back, to service and home ─
// Static paths before /{id}. Governed by the service_returns module.
$router->get('/admin/service-cases',                   [AdminMptvServiceController::class, 'index'],       'admin:executive_manager');
$router->get('/admin/service-cases/returnable',        [AdminMptvServiceController::class, 'returnable'],  'admin:executive_manager');
$router->post('/admin/service-cases',                  [AdminMptvServiceController::class, 'store'],       'admin:executive_manager');
$router->get('/admin/service-cases/{id}',              [AdminMptvServiceController::class, 'show'],        'admin:executive_manager');
$router->post('/admin/service-cases/{id}/send',        [AdminMptvServiceController::class, 'send'],        'admin:executive_manager');
$router->post('/admin/service-cases/{id}/back',        [AdminMptvServiceController::class, 'back'],        'admin:executive_manager');
$router->post('/admin/service-cases/{id}/replacement', [AdminMptvServiceController::class, 'replacement'], 'admin:executive_manager');
$router->post('/admin/service-cases/{id}/close',       [AdminMptvServiceController::class, 'close'],       'admin:executive_manager');

// ─── Inventory dashboard — the whole lifecycle on one page ───────────────────
// Its own endpoint rather than another section of the generic module dashboard:
// the questions here are "which ones, held by whom, since when", not "how many".
$router->get('/admin/inventory/dashboard', [AdminInventoryDashboardController::class, 'index'], 'admin:executive_manager,report_manager');

// ─── MP TV — Reports (req.md §10) ────────────────────────────────────────────
$router->get('/admin/reports/technicians',         [AdminMptvReportsController::class, 'technicians'],     'admin:executive_manager,report_manager');
$router->get('/admin/reports/operators',           [AdminMptvReportsController::class, 'operators'],       'admin:executive_manager,report_manager');
$router->get('/admin/reports/direct-customers',    [AdminMptvReportsController::class, 'directCustomers'], 'admin:executive_manager,report_manager');
$router->get('/admin/reports/hubs',                [AdminMptvReportsController::class, 'hubs'],            'admin:executive_manager,report_manager');

// ─── MP TV — Dashboard (req.md §4) ───────────────────────────────────────────
$router->get('/admin/mptv/dashboard',              [AdminMptvDashboardController::class, 'stats'],   'admin:executive_manager,report_manager,field_technician');
$router->get('/admin/mptv/dashboard/monthly',      [AdminMptvDashboardController::class, 'monthly'], 'admin:executive_manager,report_manager,field_technician');

// ─── Report builder + curated report library (migration 136) ────────────────
// Guarded the same way the rest of MP TV reporting is. The engine re-checks
// every dataset against the caller's role itself (guardDefinition), so these
// route guards are the outer fence, not the only one.
require_once ROOT_PATH . '/helpers/ReportEngine.php';
require_once ROOT_PATH . '/helpers/ReportCatalog.php';
require_once ROOT_PATH . '/controllers/admin/AdminReportBuilderController.php';
require_once ROOT_PATH . '/controllers/admin/AdminModuleDashboardController.php';

$router->get('/admin/reports/builder/catalog',        [AdminReportBuilderController::class, 'catalog'],      'admin:executive_manager,report_manager');
// Static '/presets' and the '{key}' form differ in segment count, so ordering
// between them is not load-bearing — but '/saved' is listed before '/saved/{id}'
// to keep the file readable in the same order a person would guess.
$router->get('/admin/reports/builder/presets',        [AdminReportBuilderController::class, 'presets'],      'admin:executive_manager,report_manager');
$router->get('/admin/reports/builder/presets/{key}',  [AdminReportBuilderController::class, 'preset'],       'admin:executive_manager,report_manager');
$router->post('/admin/reports/builder/presets/{key}/run', [AdminReportBuilderController::class, 'runPreset'], 'admin:executive_manager,report_manager');
$router->post('/admin/reports/builder/run',           [AdminReportBuilderController::class, 'run'],          'admin:executive_manager,report_manager');
$router->post('/admin/reports/builder/export',        [AdminReportBuilderController::class, 'export'],       'admin:executive_manager,report_manager');
$router->get('/admin/reports/builder/saved',          [AdminReportBuilderController::class, 'savedIndex'],   'admin:executive_manager,report_manager');
$router->post('/admin/reports/builder/saved',         [AdminReportBuilderController::class, 'savedStore'],   'admin:executive_manager,report_manager');
$router->get('/admin/reports/builder/saved/{id}',     [AdminReportBuilderController::class, 'savedShow'],    'admin:executive_manager,report_manager');
$router->put('/admin/reports/builder/saved/{id}',     [AdminReportBuilderController::class, 'savedUpdate'],  'admin:executive_manager,report_manager');
$router->delete('/admin/reports/builder/saved/{id}',  [AdminReportBuilderController::class, 'savedDestroy'], 'admin:executive_manager,report_manager');
$router->post('/admin/reports/builder/saved/{id}/run',[AdminReportBuilderController::class, 'savedRun'],     'admin:executive_manager,report_manager');

// Per-module and role-aware dashboards. field_technician is included because
// the role view is what a technician lands on after signing in.
$router->get('/admin/mptv/dashboard/modules',         [AdminModuleDashboardController::class, 'modules'],  'admin:executive_manager,report_manager,field_technician');
$router->get('/admin/mptv/dashboard/role',            [AdminModuleDashboardController::class, 'role'],     'admin:executive_manager,report_manager,field_technician');
$router->get('/admin/mptv/dashboard/module/{module}', [AdminModuleDashboardController::class, 'module'],   'admin:executive_manager,report_manager,field_technician');

// ─── MP TV — Header search across every record type ──────────────────────────
$router->get('/admin/search',                      [AdminGlobalSearchController::class, 'index'],    'admin:executive_manager,report_manager,field_technician');

// ─── MP TV: HR attendance — the daily register ───────────────────────────────
// Separate from /admin/attendance, which records §3.1 proof-of-visit sessions.
// Everyone marks their own day; only a manager records somebody else's.
$router->get('/admin/hr/attendance/summary',  [AdminHrAttendanceController::class, 'summary'],  'admin:executive_manager,report_manager');
$router->get('/admin/hr/attendance/me',       [AdminHrAttendanceController::class, 'me'],       'admin:executive_manager,report_manager,field_technician');
$router->post('/admin/hr/attendance/check-in',[AdminHrAttendanceController::class, 'checkIn'],  'admin:executive_manager,report_manager,field_technician');
$router->post('/admin/hr/attendance/check-out',[AdminHrAttendanceController::class,'checkOut'], 'admin:executive_manager,report_manager,field_technician');
$router->post('/admin/hr/attendance/mark',    [AdminHrAttendanceController::class, 'mark'],     'admin:executive_manager,report_manager');
$router->post('/admin/hr/attendance/mark-bulk', [AdminHrAttendanceController::class, 'markBulk'], 'admin:executive_manager,report_manager');
// §3.3 — where office staff may clock in from. Under /admin/hr/attendance so
// StaffAccess resolves it to the `hr_attendance` module by prefix, which is held
// by L3 and admin only — exactly who §3.3 says defines the boundary.
$router->get('/admin/hr/attendance/boundaries',       [AdminAttendanceBoundaryController::class, 'index'],   'admin:executive_manager,report_manager');
$router->post('/admin/hr/attendance/boundaries',      [AdminAttendanceBoundaryController::class, 'store'],   'admin:executive_manager');
$router->put('/admin/hr/attendance/boundaries/{id}',  [AdminAttendanceBoundaryController::class, 'update'],  'admin:executive_manager');
$router->delete('/admin/hr/attendance/boundaries/{id}',[AdminAttendanceBoundaryController::class, 'destroy'],'admin:executive_manager');

$router->get('/admin/hr/attendance',          [AdminHrAttendanceController::class, 'index'],    'admin:executive_manager,report_manager,field_technician');
$router->delete('/admin/hr/attendance/{id}',  [AdminHrAttendanceController::class, 'destroy'],  'admin:executive_manager,report_manager');
// Last on this prefix — /summary, /me and /boundaries must all be tried first.
$router->get('/admin/hr/attendance/{id}',     [AdminHrAttendanceController::class, 'show'],     'admin:executive_manager,report_manager,field_technician');

// Who am I — the UI reads this to pick a navigation set (§5.1).
$router->get('/admin/me',                          [AdminMeController::class, 'show'],               'admin:executive_manager,report_manager,field_technician');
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
$router->post('/admin/me/password',                [AdminMeController::class, 'changePassword'],     'admin:executive_manager,report_manager,field_technician');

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


// ─── MP TV v2 §3.5 — company vehicles and their movements ────────────────────
// Static paths before /{id}, as everywhere else in this file.
$router->get('/admin/vehicles/movements/open',        [AdminVehicleController::class, 'movements'],  'admin:executive_manager,field_technician');
$router->post('/admin/vehicles/movements/{id}/return',[AdminVehicleController::class, 'bringBack'],  'admin:executive_manager,field_technician');
$router->get('/admin/vehicles/movements',             [AdminVehicleController::class, 'movements'],  'admin:executive_manager,report_manager,field_technician');
$router->post('/admin/vehicles/movements',            [AdminVehicleController::class, 'takeOut'],    'admin:executive_manager,field_technician');
$router->get('/admin/vehicles',                       [AdminVehicleController::class, 'index'],      'admin:executive_manager,report_manager,field_technician');
$router->post('/admin/vehicles',                      [AdminVehicleController::class, 'store'],      'admin');
// Above the {id} routes: a literal segment has to be matched before the
// wildcard that would otherwise swallow it.
$router->get('/admin/vehicles/{id}/documents',                     [AdminVehicleController::class, 'documents'],      'admin:executive_manager,report_manager');
$router->post('/admin/vehicles/{id}/documents',                    [AdminVehicleController::class, 'uploadDocument'], 'admin:executive_manager');
$router->get('/admin/vehicles/{id}/documents/{attachment_id}/file', [AdminVehicleController::class, 'documentFile'],  'admin:executive_manager,report_manager');
$router->delete('/admin/vehicles/{id}/documents/{attachment_id}',  [AdminVehicleController::class, 'deleteDocument'], 'admin');
$router->get('/admin/vehicles/{id}/maintenance',                   [AdminVehicleController::class, 'maintenance'],    'admin:executive_manager,report_manager');
$router->post('/admin/vehicles/{id}/maintenance',                  [AdminVehicleController::class, 'storeMaintenance'], 'admin:executive_manager');
$router->post('/admin/vehicles/{id}/insurance',                    [AdminVehicleController::class, 'storeInsurance'], 'admin:executive_manager');
$router->post('/admin/vehicles/{id}/fitness',                      [AdminVehicleController::class, 'storeFitness'],   'admin:executive_manager');
$router->get('/admin/vehicles/{id}',                  [AdminVehicleController::class, 'show'],       'admin:executive_manager,report_manager,field_technician');
$router->put('/admin/vehicles/{id}',                  [AdminVehicleController::class, 'update'],     'admin');
$router->delete('/admin/vehicles/{id}',               [AdminVehicleController::class, 'destroy'],    'admin');

// ─── MP TV v2 §9.5 — Patrol Day ─────────────────────────────────────────────
$router->get('/admin/patrols',                        [AdminPatrolController::class, 'index'],       'admin:executive_manager,report_manager');
$router->post('/admin/patrols',                       [AdminPatrolController::class, 'store'],       'admin:executive_manager');
$router->put('/admin/patrols/{id}/visits/{visit_id}', [AdminPatrolController::class, 'updateVisit'], 'admin:executive_manager,report_manager');
$router->put('/admin/patrols/{id}/trunk-visits/{trunk_link_id}', [AdminPatrolController::class, 'updateTrunkVisit'], 'admin:executive_manager,report_manager');
$router->get('/admin/patrols/{id}',                   [AdminPatrolController::class, 'show'],        'admin:executive_manager,report_manager');
$router->put('/admin/patrols/{id}',                   [AdminPatrolController::class, 'update'],      'admin:executive_manager');
$router->delete('/admin/patrols/{id}',                [AdminPatrolController::class, 'destroy'],     'admin');

// ─── MP TV v2 §7.3 — stock issued to a technician, and returned ─────────────
$router->get('/admin/stock-issues/outstanding',       [AdminStockIssueController::class, 'outstanding'], 'admin:executive_manager,report_manager,field_technician');
$router->post('/admin/stock-issues/{id}/return',      [AdminStockIssueController::class, 'returnStock'], 'admin:executive_manager,field_technician');
$router->get('/admin/stock-issues',                   [AdminStockIssueController::class, 'index'],       'admin:executive_manager,report_manager,field_technician');
// After the static /outstanding path above, so "outstanding" is never read as an id.
$router->get('/admin/stock-issues/{id}',              [AdminStockIssueController::class, 'show'],        'admin:executive_manager,report_manager,field_technician');
$router->post('/admin/stock-issues',                  [AdminStockIssueController::class, 'store'],       'admin:executive_manager');
$router->delete('/admin/stock-issues/{id}',           [AdminStockIssueController::class, 'destroy'],     'admin');

// Asset Purchases — the client's "precious materials" bill register.
// /summary before /{id} or "summary" is read as an id, the same first-match
// rule the stock-issue block above follows.
$router->get('/admin/asset-purchases/summary',        [AdminAssetPurchaseController::class, 'summary'], 'admin:executive_manager,report_manager');
$router->get('/admin/asset-purchases',                [AdminAssetPurchaseController::class, 'index'],   'admin:executive_manager,report_manager');
$router->get('/admin/asset-purchases/{id}',           [AdminAssetPurchaseController::class, 'show'],    'admin:executive_manager,report_manager');
$router->post('/admin/asset-purchases',               [AdminAssetPurchaseController::class, 'store'],   'admin:executive_manager');
$router->put('/admin/asset-purchases/{id}',           [AdminAssetPurchaseController::class, 'update'],  'admin:executive_manager');
$router->delete('/admin/asset-purchases/{id}',        [AdminAssetPurchaseController::class, 'destroy'], 'admin');

// ─── MP TV v2 §1.8 — operator documents (TCL Licence, PAN, Aadhar) ──────────
$router->get('/admin/operators/{id}/documents',                    [AdminOperatorController::class, 'documents'],      'admin:executive_manager,report_manager');
$router->post('/admin/operators/{id}/documents',                   [AdminOperatorController::class, 'uploadDocument'], 'admin:executive_manager');
$router->get('/admin/operators/{id}/documents/{attachment_id}/file', [AdminOperatorController::class, 'documentFile'], 'admin:executive_manager,report_manager');
$router->delete('/admin/operators/{id}/documents/{attachment_id}', [AdminOperatorController::class, 'deleteDocument'], 'admin');

// ─── MP TV v2 §6.9 — purchase order / quote uploads on a PR ────────────────
// Phase-wise payment plan for a purchase (migration 165). The plan lives on its
// own table; settling a phase writes the real payment to the vendor ledger.
$router->post('/admin/mptv-purchase-requests/{id}/pay',                                [AdminMptvPurchaseRequestController::class, 'recordPayment'], 'admin:executive_manager');
$router->post('/admin/mptv-purchase-requests/{id}/payment-phases',                     [AdminMptvPurchaseRequestController::class, 'addPhase'],    'admin:executive_manager');
$router->post('/admin/mptv-purchase-requests/{id}/payment-phases/{phase_id}/settle',   [AdminMptvPurchaseRequestController::class, 'settlePhase'], 'admin:executive_manager');
$router->delete('/admin/mptv-purchase-requests/{id}/payment-phases/{phase_id}',        [AdminMptvPurchaseRequestController::class, 'deletePhase'], 'admin:executive_manager');
$router->get('/admin/mptv-purchase-requests/{id}/documents',                    [AdminMptvPurchaseRequestController::class, 'documents'],      'admin:executive_manager,field_technician');
$router->post('/admin/mptv-purchase-requests/{id}/documents',                   [AdminMptvPurchaseRequestController::class, 'uploadDocument'], 'admin:executive_manager');
$router->delete('/admin/mptv-purchase-requests/{id}/documents/{attachment_id}', [AdminMptvPurchaseRequestController::class, 'deleteDocument'], 'admin');

// ─── MP TV v2 §10.4 — day-wise / month-wise service report ─────────────────
$router->get('/admin/reports/service-log',            [AdminMptvReportsController::class, 'serviceLog'], 'admin:executive_manager,report_manager');

// A save that carries a request key it has used before gets its first answer
// back instead of running twice (helpers/RequestKeys.php, migration 206).
$_rkRequest = new Request();
RequestKeys::begin($requestMethod, $_rkRequest->path(), $_rkRequest->bearerToken());
unset($_rkRequest);

// Dispatch
$router->dispatch();
