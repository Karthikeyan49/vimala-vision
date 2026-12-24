<?php
declare(strict_types=1);

class Router
{
    private array $routes = [];

    /** Compiled route patterns, keyed by pattern. Each is matched up to twice per request. */
    private array $compiled = [];

    public function get(string $path, array $handler, bool|string $auth = false): void    { $this->add('GET',    $path, $handler, $auth); }
    public function post(string $path, array $handler, bool|string $auth = false): void   { $this->add('POST',   $path, $handler, $auth); }
    public function put(string $path, array $handler, bool|string $auth = false): void    { $this->add('PUT',    $path, $handler, $auth); }
    public function patch(string $path, array $handler, bool|string $auth = false): void  { $this->add('PATCH',  $path, $handler, $auth); }
    public function delete(string $path, array $handler, bool|string $auth = false): void { $this->add('DELETE', $path, $handler, $auth); }

    private function add(string $method, string $path, array $handler, bool|string $auth): void
    {
        $this->routes[] = compact('method', 'path', 'handler', 'auth');
    }

    public function dispatch(): void
    {
        $request     = new Request();
        $httpMethod  = $request->method();
        $uri         = $request->path();
        $pathMatched = false;

        foreach ($this->routes as $route) {
            $params = $this->matchPath($route['path'], $uri);
            if ($params === null) {
                continue;
            }

            $pathMatched = true;

            if ($route['method'] !== $httpMethod) {
                continue;
            }

            $request->params = $params;

            $this->applyGuard($request, $route['auth'], $httpMethod, $uri);

            [$class, $action] = $route['handler'];
            (new $class())->$action($request);
            return;
        }

        if ($pathMatched) {
            $allowed = [];
            foreach ($this->routes as $r) {
                if ($this->matchPath($r['path'], $uri) !== null) {
                    $allowed[] = $r['method'];
                }
            }
            header('Allow: ' . implode(', ', array_unique($allowed)));
            Response::error('Method not allowed', 405);
        }

        Response::error('Route not found', 404);
    }

    /**
     * Run the guard a route declared.
     *
     * The whole guard vocabulary lives here, in one place, because this method is
     * the only thing standing between a URL and a controller.
     *
     * It used to derive "is this route public?" by NOT matching any known guard,
     * which inverted the failure mode: a guard string the dispatcher did not
     * recognise — 'Admin' with a capital A (str_starts_with is case-sensitive),
     * a role vocabulary that got renamed, a plain typo — silently published that
     * endpoint to the internet instead of closing it. Now only the two spellings
     * that actually mean "no authentication" are public and everything else must
     * be recognised by name; an unknown guard is a refusal.
     *
     * Every route registered today uses a guard listed below, so this changes
     * nothing that currently works. It only changes what a future mistake costs.
     */
    private function applyGuard(Request $request, bool|string $auth, string $method, string $uri): void
    {
        // The only two values that mean "public". `false` is the parameter
        // default; '' is what an empty guard argument would produce.
        if ($auth === false || $auth === '') {
            $this->bootPublicTenant($request);
            return;
        }

        // Role-scoped admin guards keep the prefix form ('admin:owner,sales') —
        // AdminMiddleware parses the role list out of the string itself.
        if (is_string($auth) && str_starts_with($auth, 'admin')) {
            AuthMiddleware::handle($request);
            AdminMiddleware::handle($request, $auth);
            return;
        }

        // The template's 'customer', 'employee', 'platform' and 'dealer' guards
        // are gone with their portals: the business has staff logins only. A route
        // still naming one falls through to the refusal below.
        if ($auth === true || $auth === 'auth') {
            AuthMiddleware::handle($request);
            return;
        }

        // An unrecognised guard is a configuration bug, never an open door.
        error_log(sprintf(
            '[Router] Unknown route guard %s on %s %s — refusing to serve the route',
            var_export($auth, true),
            $method,
            $uri
        ));
        Response::error('Server misconfiguration', 500);
    }

    /**
     * Tenant resolution for a public route.
     *
     * Public routes don't run AuthMiddleware, but a logged-in user still sends
     * their Bearer token (e.g. an admin using the app on the apex host hitting
     * the public /products). Prefer that token's tenant; otherwise resolve from
     * the request host (subdomain / custom domain / X-Tenant header). A truly
     * anonymous apex call still resolves to no tenant (marketing/signup) and
     * storefront queries fail closed via Database::tenantId().
     */
    private function bootPublicTenant(Request $request): void
    {
        if (!defined('TENANCY_ENABLED') || !TENANCY_ENABLED) {
            return;
        }

        $tok     = $request->bearerToken();
        $payload = $tok ? JWT::decode($tok) : null;

        if ($payload && isset($payload['tid'])) {
            TenantContext::boot((int) $payload['tid']);
        } else {
            TenantContext::boot();
        }
    }

    private function matchPath(string $pattern, string $uri): ?array
    {
        $regex = $this->compiled[$pattern] ??= $this->compile($pattern);

        if (!preg_match($regex, $uri, $matches)) {
            return null;
        }

        return array_filter($matches, fn($k) => is_string($k), ARRAY_FILTER_USE_KEY);
    }

    /**
     * Compile a route pattern into a regex.
     *
     * Everything OUTSIDE a {param} is quoted before it becomes part of the
     * pattern. No route registered today contains a regex metacharacter, so this
     * matches exactly what the previous straight interpolation matched — but it
     * means a future path carrying one ('/admin/reports/summary.csv') matches
     * that dot literally instead of matching any character, which would have let
     * one route quietly answer for another with a different guard.
     *
     * The D modifier stops '$' from also matching immediately before a trailing
     * newline, so a path cannot be smuggled past an exact comparison elsewhere
     * (StaffAccess resolves a module from this same string).
     */
    private function compile(string $pattern): string
    {
        $regex = '';
        foreach (preg_split('/(\{\w+\})/', $pattern, -1, PREG_SPLIT_DELIM_CAPTURE) as $part) {
            if ($part === '') {
                continue;
            }
            if (preg_match('/^\{(\w+)\}$/', $part, $p)) {
                $regex .= '(?P<' . $p[1] . '>[^/]+)';
            } else {
                $regex .= preg_quote($part, '#');
            }
        }

        return '#^' . $regex . '$#D';
    }
}
