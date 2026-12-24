<?php
declare(strict_types=1);

/**
 * Domain exception carrying an HTTP status plus a
 * machine-readable error code and optional field errors.
 *
 * Throw it from anywhere — including inside Database::transaction(), which
 * rolls back and rethrows — and the handler in index.php turns it into the
 * standard error envelope. That is what keeps multi-step operations atomic:
 * a failed check never leaves half the rows written.
 */
class AppException extends RuntimeException
{
    public function __construct(
        string $message,
        int $status = 400,
        public readonly string $errorCode = '',
        public readonly ?array $errors = null
    ) {
        parent::__construct($message, $status);
    }

    public static function validation(array $errors, string $message = 'Validation failed'): self
    {
        // Lead with the first field's reason — it is what the toast shows.
        $first = reset($errors);
        $first = is_array($first) ? (string)reset($first) : (string)$first;
        return new self($first !== '' ? $first : $message, 422, 'validation_error', $errors);
    }

    public static function notFound(string $what = 'Record'): self
    {
        return new self("$what not found", 404, 'not_found');
    }

    public static function forbidden(string $message = 'You do not have permission to do this.'): self
    {
        return new self($message, 403, 'forbidden');
    }

    /** Someone else changed the record first, or a duplicate exists. */
    public static function conflict(string $message): self
    {
        return new self($message, 409, 'conflict');
    }

    /** The garment/order is not in a state that allows this action. */
    public static function invalidState(string $message): self
    {
        return new self($message, 409, 'invalid_state');
    }

    /** A business rule refuses the request (e.g. delivery before ready). */
    public static function businessRule(string $message): self
    {
        return new self($message, 422, 'business_rule');
    }
}
