<?php
/** @var Router $router */

// Developer brief v2 Phase 4 — people (database/028_work.sql): TM-08 tasks and My Work, requests, TM-09 head reports
// and meetings, work shifts and approval routing. Fixed paths sit before {id}; ids are digits only.

// TM-08 My Work, tasks
$router->get('/my-work',                         [TaskController::class, 'myWork'], 'perm:tasks.do|tasks.manage|checklists.do');
$router->get('/tasks/board',                     [TaskController::class, 'board'],  'perm:tasks.do|tasks.manage');
$router->get('/tasks/people',                    [StaffController::class, 'options'], 'perm:tasks.do|tasks.manage|checklists.do|checklists.verify|checklists.manage');
$router->get('/tasks',                           [TaskController::class, 'index'],  'perm:tasks.do|tasks.manage');
$router->post('/tasks',                          [TaskController::class, 'store'],  'perm:tasks.do|tasks.manage');
$router->get('/tasks/{id}',                      [TaskController::class, 'show'],   'perm:tasks.do|tasks.manage');
$router->put('/tasks/{id}',                      [TaskController::class, 'update'], 'perm:tasks.do|tasks.manage');
$router->post('/tasks/{id}/start',               [TaskController::class, 'step'], 'perm:tasks.do|tasks.manage');
$router->post('/tasks/{id}/report',              [TaskController::class, 'step'], 'perm:tasks.do|tasks.manage');
$router->post('/tasks/{id}/verify',              [TaskController::class, 'step'], 'perm:tasks.do|tasks.manage');
$router->post('/tasks/{id}/return',              [TaskController::class, 'step'], 'perm:tasks.do|tasks.manage');
$router->post('/tasks/{id}/cancel',              [TaskController::class, 'step'], 'perm:tasks.do|tasks.manage');
$router->post('/tasks/{id}/notes',               [TaskController::class, 'note'],   'perm:tasks.do|tasks.manage');

// Requests (manpower, material, equipment, information, permission) — head first, then the owner
$router->get('/work-requests',                   [WorkRequestController::class, 'index'], 'perm:tasks.do|tasks.manage');
$router->post('/work-requests',                  [WorkRequestController::class, 'store'], 'perm:tasks.do|tasks.manage');
$router->get('/work-requests/{id}',              [WorkRequestController::class, 'show'], 'perm:tasks.do|tasks.manage');
$router->put('/work-requests/{id}',              [WorkRequestController::class, 'update'], 'perm:tasks.do|tasks.manage');
$router->post('/work-requests/{id}/escalate',    [WorkRequestController::class, 'step'], 'perm:tasks.do|tasks.manage');
$router->post('/work-requests/{id}/approve',     [WorkRequestController::class, 'step'], 'perm:tasks.do|tasks.manage');
$router->post('/work-requests/{id}/decline',     [WorkRequestController::class, 'step'], 'perm:tasks.do|tasks.manage');
$router->post('/work-requests/{id}/resolve',     [WorkRequestController::class, 'step'], 'perm:tasks.do|tasks.manage');
$router->post('/work-requests/{id}/cancel',      [WorkRequestController::class, 'step'], 'perm:tasks.do|tasks.manage');

// TM-09 Head reports and meetings (a head is someone others report to; checked inside)
$router->get('/team-reports',                    [TeamController::class, 'reports'],      'perm:tasks.do|tasks.manage');
$router->post('/team-reports',                   [TeamController::class, 'createReport'], 'perm:tasks.do|tasks.manage');
$router->get('/team-reports/{id}',               [TeamController::class, 'report'],       'perm:tasks.do|tasks.manage');
$router->put('/team-reports/{id}',               [TeamController::class, 'updateReport'], 'perm:tasks.do|tasks.manage');
$router->post('/team-reports/{id}/refresh',      [TeamController::class, 'reportStep'], 'perm:tasks.do|tasks.manage');
$router->post('/team-reports/{id}/submit',       [TeamController::class, 'reportStep'], 'perm:tasks.do|tasks.manage');
$router->post('/team-reports/{id}/review',       [TeamController::class, 'reportStep'], 'perm:tasks.do|tasks.manage');
$router->get('/meetings',                        [TeamController::class, 'meetings'],     'perm:tasks.do|tasks.manage');
$router->post('/meetings',                       [TeamController::class, 'createMeeting'], 'perm:tasks.do|tasks.manage');
$router->get('/meetings/{id}',                   [TeamController::class, 'meeting'],      'perm:tasks.do|tasks.manage');
$router->put('/meetings/{id}',                   [TeamController::class, 'updateMeeting'], 'perm:tasks.do|tasks.manage');
$router->post('/meetings/{id}/actions',          [TeamController::class, 'addMeetingAction'], 'perm:tasks.do|tasks.manage');
$router->post('/meetings/{id}/close',            [TeamController::class, 'closeMeeting'], 'perm:tasks.do|tasks.manage');

// Work shifts (HR-02) and approval routing
$router->get('/work-shifts',                     [WorkShiftController::class, 'index'],  'perm:attendance.manage|payroll.view|staff.manage');
$router->post('/work-shifts',                    [WorkShiftController::class, 'save'],   'perm:attendance.manage');
$router->put('/work-shifts/{id}',                [WorkShiftController::class, 'save'],   'perm:attendance.manage');
$router->post('/work-shifts/{id}/assign',        [WorkShiftController::class, 'assign'], 'perm:attendance.manage');
$router->get('/approval-routes',                 [WorkShiftController::class, 'routes'],      'perm:settings.manage|leave.approve|payroll.manage');
$router->post('/approval-routes',                [WorkShiftController::class, 'addRoute'],    'perm:settings.manage');
$router->delete('/approval-routes/{id}',         [WorkShiftController::class, 'removeRoute'], 'perm:settings.manage');
