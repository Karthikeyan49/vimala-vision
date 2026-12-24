<?php
declare(strict_types=1);

/**
 * The router, with the guard vocabulary:
 *
 *   false / ''            public (only the auth endpoints)
 *   true  / 'auth'        any signed-in user
 *   'perm:a.b'            signed in AND holds permission a.b
 *   'perm:a.b|c.d'        signed in AND holds ANY of the listed permissions
 *
 * Kept from the original: an UNKNOWN guard string refuses the route (500)
 * instead of silently publishing it, the path compiler quotes literals, and
 * {params} never match '/'. A record id — {id} or any {…Id} — matches digits
 * only, so /orders/1abc is "not found" rather than order 1.
 */
class Router
{
    private array $routes = [];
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
                if ($this->matchPath($r['path'], $uri) !== null) $allowed[] = $r['method'];
            }
            header('Allow: ' . implode(', ', array_unique($allowed)));
            Response::error('Method not allowed', 405);
        }

        Response::error('Route not found', 404);
    }

    private function applyGuard(Request $request, bool|string $auth, string $method, string $uri): void
    {
        if ($auth === false || $auth === '') {
            return;
        }
        if ($auth === true || $auth === 'auth') {
            AuthMiddleware::handle($request);
            return;
        }
        if (is_string($auth) && str_starts_with($auth, 'perm:')) {
            $perms = array_values(array_filter(array_map('trim', explode('|', substr($auth, 5)))));
            if (!$perms) {
                $this->misconfigured($auth, $method, $uri);
            }
            AuthMiddleware::handle($request);
            Permission::requireAny($request, $perms);
            return;
        }
        $this->misconfigured($auth, $method, $uri);
    }

    private function misconfigured(bool|string $auth, string $method, string $uri): never
    {
        error_log(sprintf('[Router] Unknown route guard %s on %s %s — refusing', var_export($auth, true), $method, $uri));
        Response::error('Server misconfiguration', 500);
    }

    private function matchPath(string $pattern, string $uri): ?array
    {
        $regex = $this->compiled[$pattern] ??= $this->compile($pattern);
        if (!preg_match($regex, $uri, $matches)) {
            return null;
        }
        return array_filter($matches, fn($k) => is_string($k), ARRAY_FILTER_USE_KEY);
    }

    private function compile(string $pattern): string
    {
        $regex = '';
        foreach (preg_split('/(\{\w+\})/', $pattern, -1, PREG_SPLIT_DELIM_CAPTURE) as $part) {
            if ($part === '') continue;
            if (preg_match('/^\{(\w+)\}$/', $part, $p)) {
                $isId = $p[1] === 'id' || str_ends_with($p[1], 'Id');
                $regex .= '(?P<' . $p[1] . '>' . ($isId ? '\d+' : '[^/]+') . ')';
            } else {
                $regex .= preg_quote($part, '#');
            }
        }
        return '#^' . $regex . '$#D';
    }
}
