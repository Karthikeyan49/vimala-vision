<?php
/** @var Router $router */

// AC-05 Statements and opening balances
$router->get('/parties/{id}/statement',          [StatementController::class, 'statement'],  'perm:accounts.view');
$router->get('/statements/parties',              [StatementController::class, 'parties'],    'perm:accounts.view');
$router->put('/parties/{id}/opening-balance',    [StatementController::class, 'setOpening'], 'perm:accounts.manage');
$router->post('/opening-balances/preview',       [StatementController::class, 'preview'],    'perm:accounts.manage');
$router->post('/opening-balances/import',        [StatementController::class, 'import'],     'perm:accounts.manage');

// AC-08 Credit & debit notes, write-off
$router->get('/notes',                           [NoteController::class, 'index'],             'perm:accounts.view');
$router->get('/notes/{id}',                      [NoteController::class, 'show'],              'perm:accounts.view|sales.view');
$router->post('/notes',                          [NoteController::class, 'create'],            'perm:accounts.manage');
$router->post('/notes/{id}/apply',               [NoteController::class, 'apply'],             'perm:accounts.manage');
$router->post('/notes/{id}/cancel',              [NoteController::class, 'cancel'],            'perm:accounts.manage');
$router->post('/invoices/{id}/write-off',        [NoteController::class, 'writeOff'],          'perm:accounts.manage');
$router->post('/settlements/{id}/reverse',       [NoteController::class, 'reverseSettlement'], 'perm:accounts.manage');

// AC-g Job-work bills
$router->get('/job-work-bills/pending',          [AccountsController::class, 'pendingJobWorkBills'], 'perm:accounts.view');
$router->post('/supplier-bills/from-job-work',   [AccountsController::class, 'createJobWorkBill'],   'perm:accounts.manage');

// AC-06 Expenses
$router->get('/expenses',                        [ExpenseController::class, 'index'],         'perm:expenses.record|accounts.view');
$router->get('/expenses/{id}',                   [ExpenseController::class, 'show'],          'perm:expenses.record|accounts.view');
$router->post('/expenses',                       [ExpenseController::class, 'create'],        'perm:expenses.record');
$router->put('/expenses/{id}',                   [ExpenseController::class, 'update'],        'perm:expenses.record|accounts.manage');
$router->post('/expenses/{id}/post',             [ExpenseController::class, 'post'],          'perm:expenses.record');
$router->post('/expenses/{id}/cancel',           [ExpenseController::class, 'cancel'],        'perm:expenses.record|accounts.manage');
$router->get('/expense-categories',              [ExpenseController::class, 'categories'],    'perm:expenses.record|accounts.view');
$router->post('/expense-categories',             [ExpenseController::class, 'saveCategory'],  'perm:accounts.manage');
$router->put('/expense-categories/{id}',         [ExpenseController::class, 'saveCategory'],  'perm:accounts.manage');
$router->get('/recurring-expenses',              [ExpenseController::class, 'recurring'],     'perm:accounts.view');
$router->get('/recurring-expenses/{id}',         [ExpenseController::class, 'recurringOne'],  'perm:accounts.view');
$router->post('/recurring-expenses',             [ExpenseController::class, 'saveRecurring'], 'perm:accounts.manage');
$router->post('/recurring-expenses/generate',    [ExpenseController::class, 'generate'],      'perm:accounts.manage');
$router->put('/recurring-expenses/{id}',         [ExpenseController::class, 'saveRecurring'], 'perm:accounts.manage');

// AC-07 Cash & Bank
$router->get('/money-accounts',                  [BankingController::class, 'accounts'],      'perm:banking.manage|accounts.view|expenses.record');
$router->get('/money-accounts/{id}',             [BankingController::class, 'account'],       'perm:banking.manage|accounts.view');
$router->post('/money-accounts',                 [BankingController::class, 'saveAccount'],   'perm:banking.manage');
$router->put('/money-accounts/{id}',             [BankingController::class, 'saveAccount'],   'perm:banking.manage');
$router->get('/money-book',                      [BankingController::class, 'book'],          'perm:banking.manage|accounts.view');
$router->get('/day-book',                        [BankingController::class, 'dayBook'],       'perm:banking.manage|accounts.view');
$router->get('/contra',                          [BankingController::class, 'contra'],        'perm:banking.manage|accounts.view');
$router->post('/contra',                         [BankingController::class, 'createContra'],  'perm:banking.manage');
$router->post('/contra/{id}/cancel',             [BankingController::class, 'cancelContra'],  'perm:banking.manage');
$router->get('/cheques',                         [BankingController::class, 'cheques'],       'perm:banking.manage|accounts.view');
$router->post('/cheques/{id}/deposit',           [BankingController::class, 'deposit'],       'perm:banking.manage');
$router->post('/cheques/{id}/clear',             [BankingController::class, 'clear'],         'perm:banking.manage');
$router->post('/cheques/{id}/unclear',           [BankingController::class, 'unclear'],       'perm:banking.manage');
$router->post('/cheques/{id}/bounce',            [BankingController::class, 'bounce'],        'perm:banking.manage');
$router->post('/cheques/{id}/cancel',            [BankingController::class, 'cancelCheque'],  'perm:banking.manage');
$router->get('/bank-reconciliation',             [BankingController::class, 'reconciliation'], 'perm:banking.manage|accounts.view');
$router->post('/bank-reconciliation',            [BankingController::class, 'reconcile'],      'perm:banking.manage');
$router->post('/bank-reconciliation/fee',        [BankingController::class, 'recordFee'],      'perm:banking.manage');

// AC-09 GST Returns
$router->get('/gst/gstr1',                       [GstController::class, 'gstr1'],             'perm:gst.view');
$router->get('/gst/gstr3b',                      [GstController::class, 'gstr3b'],            'perm:gst.view');
$router->put('/gst/gstr3b/worksheet',            [GstController::class, 'updateWorksheet'],  'perm:gst.view');
$router->get('/gst/purchase-register',           [GstController::class, 'purchaseRegister'],  'perm:gst.view');
$router->get('/gst/sales-by-shop',               [GstController::class, 'salesByShop'],       'perm:gst.view');

// AC-10 Tally Export
$router->get('/tally/preview',                   [TallyController::class, 'preview'],         'perm:accounts.export');
$router->get('/tally/export',                    [TallyController::class, 'export'],          'perm:accounts.export');
$router->get('/tally/exports',                   [TallyController::class, 'exports'],         'perm:accounts.export');
$router->get('/tally/ledgers',                   [TallyController::class, 'ledgers'],         'perm:accounts.export');
$router->put('/tally/ledgers',                   [TallyController::class, 'saveLedgers'],     'perm:accounts.export');
