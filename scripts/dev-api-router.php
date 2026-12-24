<?php
/**
 * Local development server for the PHP API.
 *
 *   php -S 127.0.0.1:8000 scripts/dev-api-router.php
 *
 * Serves /api/* from backend/index.php, as Apache does on the server where the
 * same folder is public_html/api. The backend reads its settings from the
 * .env file in the project root (copy .env.example).
 */
$uri = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
if (str_starts_with($uri, '/api/') || $uri === '/api') {
    chdir(__DIR__ . '/../backend');
    require __DIR__ . '/../backend/index.php';
    return true;
}
http_response_code(404);
echo 'Only /api is served here. Run the screens with: cd frontend && npm run dev';
return true;
