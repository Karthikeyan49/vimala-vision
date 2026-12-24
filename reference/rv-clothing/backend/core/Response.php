<?php
declare(strict_types=1);

/**
 * JSON envelope, with a machine-readable `code` on errors
 * so the browser can tell a validation error from a permission error from a
 * conflict without parsing sentences (§32).
 *
 *   { success: true,  message, data }
 *   { success: true,  data, pagination }
 *   { success: true,  message, data, total }   a capped work list's true size (check 4.2)
 *   { success: false, message, code, errors? }
 */
class Response
{
    private const DEFAULT_CODES = [
        400 => 'bad_request',
        401 => 'unauthenticated',
        403 => 'forbidden',
        404 => 'not_found',
        405 => 'method_not_allowed',
        409 => 'conflict',
        413 => 'payload_too_large',
        415 => 'unsupported_media_type',
        422 => 'validation_error',
        429 => 'rate_limited',
        500 => 'server_error',
        503 => 'unavailable',
    ];

    /** `$extra` sits beside `data` — e.g. `total` for a work list that stops at a fixed number. */
    public static function success(mixed $data = null, string $message = 'Success', int $code = 200, array $extra = []): never
    {
        self::send(['success' => true, 'message' => $message, 'data' => $data] + $extra, $code);
    }

    public static function error(string $message, int $code = 400, mixed $errors = null, ?string $errorCode = null): never
    {
        $body = [
            'success' => false,
            'message' => $message,
            'code'    => $errorCode ?: (self::DEFAULT_CODES[$code] ?? 'error'),
        ];
        if ($errors !== null) {
            $body['errors'] = $errors;
        }
        self::send($body, $code);
    }

    public static function validationError(array $errors): never
    {
        self::error('Validation failed', 422, $errors, 'validation_error');
    }

    public static function paginated(array $data, array $pagination, int $code = 200, array $extra = []): never
    {
        self::send(['success' => true, 'data' => $data, 'pagination' => $pagination] + $extra, $code);
    }

    private static function send(array $body, int $code): never
    {
        http_response_code($code);
        echo json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        exit;
    }
}
