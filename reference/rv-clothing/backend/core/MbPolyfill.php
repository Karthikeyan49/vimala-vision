<?php
declare(strict_types=1);

/**
 * Fallbacks for the four mbstring functions the API uses, for a PHP build
 * without the mbstring extension (some Linux dev boxes). Each is defined only
 * when missing, so a server with mbstring uses the real thing. UTF-8 only,
 * which is all this application stores.
 */
if (!function_exists('mb_strlen')) {
    function mb_strlen(string $s, ?string $encoding = null): int
    {
        return preg_match_all('/./us', $s) ?: strlen($s);
    }
}
if (!function_exists('mb_substr')) {
    function mb_substr(string $s, int $start, ?int $length = null, ?string $encoding = null): string
    {
        $chars = preg_split('//u', $s, -1, PREG_SPLIT_NO_EMPTY);
        if ($chars === false) return substr($s, $start, $length ?? PHP_INT_MAX);
        return implode('', array_slice($chars, $start, $length));
    }
}
if (!function_exists('mb_strtolower')) {
    function mb_strtolower(string $s, ?string $encoding = null): string
    {
        return strtolower($s);
    }
}
if (!function_exists('mb_strtoupper')) {
    function mb_strtoupper(string $s, ?string $encoding = null): string
    {
        return strtoupper($s);
    }
}
