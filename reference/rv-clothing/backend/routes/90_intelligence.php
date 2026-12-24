<?php
declare(strict_types=1);

// Intelligence: AI Chat, Insights and AI Settings (docs/IMPLEMENTATION-PLAN.md row 26). Every lookup is read-only
// and limited to the asker's permissions and locations (services/BusinessData.php); the AI only words the answer.
$router->get('/intelligence/status',   [IntelligenceController::class, 'status'],   'perm:ai.use');
$router->post('/intelligence/chat',    [IntelligenceController::class, 'chat'],     'perm:ai.use');
// Insights open to ai.use OR reports.view — the same rule as the menu entry, so reports.view alone is not met with a 403.
$router->get('/intelligence/insights', [IntelligenceController::class, 'insights'], 'perm:ai.use|reports.view');
$router->post('/intelligence/insights', [IntelligenceController::class, 'generate'], 'perm:ai.use|reports.view');

// AI providers and keys — the owner only (ai.manage). A key is checked with its provider, stored encrypted, and
// never returned: the page only ever gets its last four characters.
$router->get('/intelligence/ai-settings',          [IntelligenceController::class, 'aiSettings'], 'perm:ai.manage');
$router->post('/intelligence/ai-settings',         [IntelligenceController::class, 'saveKey'],    'perm:ai.manage');
$router->post('/intelligence/ai-settings/check',   [IntelligenceController::class, 'checkKey'],   'perm:ai.manage');
$router->post('/intelligence/ai-settings/offline', [IntelligenceController::class, 'setOffline'], 'perm:ai.manage');
$router->post('/intelligence/ai-settings/main',    [IntelligenceController::class, 'mainKey'],    'perm:ai.manage');
$router->post('/intelligence/ai-settings/remove',  [IntelligenceController::class, 'removeKey'],  'perm:ai.manage');
