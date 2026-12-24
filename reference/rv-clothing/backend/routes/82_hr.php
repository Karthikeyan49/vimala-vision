<?php
/** @var Router $router */

// TM-05 Attendance, TM-06 Leave, TM-07 Payroll (database/020_hr.sql). Order matters only where a fixed path
// sits beside {id}: ids are digits, so /attendance/day never matches /attendance/{id}.

// Attendance — the signed-in person (Staff app)
$router->get('/attendance/me',                       [AttendanceController::class, 'me'],        'perm:attendance.mark|leave.request|checklists.do|checklists.verify|field.log|leads.view|tasks.do');
$router->post('/attendance/check-in',                [AttendanceController::class, 'checkIn'],   'perm:attendance.mark');
$router->post('/attendance/check-out',               [AttendanceController::class, 'checkOut'],  'perm:attendance.mark');
$router->post('/attendance/records/{id}/photo',      [AttendanceController::class, 'photo'],     'perm:attendance.mark|attendance.manage');
$router->post('/attendance/records/{id}/overtime',   [AttendanceController::class, 'overtime'],  'perm:attendance.manage|payroll.manage');
// Attendance — managers (the register is read-only for payroll.view)
$router->get('/attendance/day',                      [AttendanceController::class, 'day'],       'perm:attendance.manage|payroll.view');
$router->get('/attendance/month',                    [AttendanceController::class, 'month'],     'perm:attendance.manage|payroll.view');
$router->get('/attendance/staff/{id}',               [AttendanceController::class, 'person'],    'perm:attendance.manage|payroll.view');
$router->post('/attendance/mark',                    [AttendanceController::class, 'mark'],      'perm:attendance.manage');
$router->get('/attendance/config',                   [AttendanceController::class, 'config'],    'perm:attendance.mark|attendance.manage|payroll.view|leave.request');
$router->put('/attendance/config',                   [AttendanceController::class, 'saveConfig'], 'perm:attendance.manage');
$router->get('/holidays',                            [AttendanceController::class, 'holidays'],  'perm:attendance.mark|attendance.manage|payroll.view|leave.request');
$router->post('/holidays',                           [AttendanceController::class, 'addHoliday'], 'perm:attendance.manage');
$router->put('/holidays/{id}',                       [AttendanceController::class, 'saveHoliday'], 'perm:attendance.manage');
$router->delete('/holidays/{id}',                    [AttendanceController::class, 'deleteHoliday'], 'perm:attendance.manage');

// Leave
$router->get('/leave/types',                         [LeaveController::class, 'types'],          'perm:leave.request|leave.approve|attendance.manage');
$router->post('/leave/types',                        [LeaveController::class, 'addType'],        'perm:leave.approve');
$router->put('/leave/types/{id}',                    [LeaveController::class, 'saveType'],       'perm:leave.approve');
$router->get('/leave/me',                            [LeaveController::class, 'me'],             'perm:leave.request');
$router->get('/leave/preview',                       [LeaveController::class, 'preview'],        'perm:leave.request|leave.approve|attendance.manage');
$router->get('/leave/balances',                      [LeaveController::class, 'balances'],       'perm:leave.approve|attendance.manage');
$router->get('/leave/calendar',                      [LeaveController::class, 'calendar'],       'perm:leave.approve|attendance.manage');
$router->get('/leave/requests',                      [LeaveController::class, 'index'],          'perm:leave.approve|attendance.manage');
$router->get('/leave/requests/{id}',                 [LeaveController::class, 'show'],           'perm:leave.request|leave.approve|attendance.manage');
$router->post('/leave/requests',                     [LeaveController::class, 'store'],          'perm:leave.request|leave.approve|attendance.manage');
$router->put('/leave/requests/{id}',                 [LeaveController::class, 'update'],         'perm:leave.request|leave.approve|attendance.manage');
$router->post('/leave/requests/{id}/cancel',         [LeaveController::class, 'cancel'],         'perm:leave.request|leave.approve|attendance.manage');
$router->post('/leave/requests/{id}/curtail',        [LeaveController::class, 'curtail'],        'perm:leave.approve|attendance.manage');
$router->post('/leave/requests/{id}/approve',        [LeaveController::class, 'approve'],        'perm:leave.approve');
$router->post('/leave/requests/{id}/reject',         [LeaveController::class, 'reject'],         'perm:leave.approve');

// Payroll
$router->get('/payroll/runs',                        [PayrollController::class, 'runs'],         'perm:payroll.view');
$router->post('/payroll/runs',                       [PayrollController::class, 'generate'],     'perm:payroll.manage');
$router->get('/payroll/runs/{id}',                   [PayrollController::class, 'show'],         'perm:payroll.view');
$router->delete('/payroll/runs/{id}',                [PayrollController::class, 'destroy'],      'perm:payroll.manage');
$router->post('/payroll/runs/{id}/regenerate',       [PayrollController::class, 'regenerate'],   'perm:payroll.manage');
$router->post('/payroll/runs/{id}/finalise',         [PayrollController::class, 'finalise'],     'perm:payroll.manage');
$router->post('/payroll/runs/{id}/reopen',           [PayrollController::class, 'reopen'],       'perm:payroll.manage');
$router->post('/payroll/runs/{id}/pay',              [PayrollController::class, 'pay'],          'perm:payroll.manage');
$router->get('/payroll/runs/{id}/bank-transfer',     [PayrollController::class, 'bankTransfer'], 'perm:payroll.view');
$router->get('/payroll/runs/{id}/slips',             [PayrollController::class, 'slips'],        'perm:payroll.view');
$router->put('/payroll/lines/{id}',                  [PayrollController::class, 'updateLine'],   'perm:payroll.manage');
$router->get('/payroll/lines/{id}/slip',             [PayrollController::class, 'slip'],         'perm:payroll.view');
$router->get('/payroll/my',                          [PayrollController::class, 'my'],           'perm:attendance.mark|leave.request|payroll.view');
$router->get('/payroll/my/{id}',                     [PayrollController::class, 'mySlip'],       'perm:attendance.mark|leave.request|payroll.view');
$router->get('/payroll/staff',                       [PayrollController::class, 'paySetup'],     'perm:payroll.view');
$router->put('/payroll/staff/{id}',                  [PayrollController::class, 'setPay'],       'perm:payroll.manage');
$router->get('/payroll/accounts',                    [PayrollController::class, 'accounts'],     'perm:payroll.manage');

// Salary advances
$router->get('/salary-advances',                     [PayrollController::class, 'advances'],     'perm:payroll.view');
$router->post('/salary-advances',                    [PayrollController::class, 'requestAdvance'], 'perm:payroll.manage');
$router->put('/salary-advances/{id}',                [PayrollController::class, 'updateAdvance'],  'perm:payroll.manage');
$router->get('/salary-advances/{id}',                [PayrollController::class, 'advance'],      'perm:payroll.view');
$router->post('/salary-advances/{id}/cancel',        [PayrollController::class, 'cancelAdvance'], 'perm:payroll.manage');
$router->post('/salary-advances/{id}/return',        [PayrollController::class, 'returnAdvance'], 'perm:payroll.manage');
$router->post('/salary-advances/{id}/approve',       [PayrollController::class, 'approveAdvance'], 'perm:payroll.manage');
$router->post('/salary-advances/{id}/reject',        [PayrollController::class, 'rejectAdvance'], 'perm:payroll.manage');
