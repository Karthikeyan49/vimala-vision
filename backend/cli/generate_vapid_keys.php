<?php
declare(strict_types=1);

/**
 * Print a VAPID key pair suitable for the deployment root .env. Run locally or on the host:
 *
 *   php api/cli/generate_vapid_keys.php
 *
 * Never commit the output: VAPID_PRIVATE_KEY identifies this application's
 * sender to the browser push service and belongs only in the deployment .env.
 */

if (!extension_loaded('openssl')) {
    fwrite(STDERR, "OpenSSL is required to generate VAPID keys\n");
    exit(1);
}

$key = openssl_pkey_new([
    'private_key_type' => OPENSSL_KEYTYPE_EC,
    'curve_name'       => 'prime256v1',
]);
if ($key === false || !openssl_pkey_export($key, $privatePem)) {
    fwrite(STDERR, "Could not create VAPID key pair\n");
    exit(1);
}
$details = openssl_pkey_get_details($key);
$x = $details['ec']['x'] ?? null;
$y = $details['ec']['y'] ?? null;
if (!is_string($x) || !is_string($y) || $x === '' || $y === '' || strlen($x) > 32 || strlen($y) > 32) {
    fwrite(STDERR, "Could not read VAPID public key\n");
    exit(1);
}

/*
 * Left-pad each coordinate to 32 bytes.
 *
 * OpenSSL returns X and Y as big-endian integers with leading zero bytes
 * stripped, so about one coordinate in 256 comes back at 31 bytes or shorter.
 * Requiring exactly 32 made the script fail on those keys with "Could not read
 * VAPID public key" — an error that reads like a broken OpenSSL rather than a
 * key that simply needed padding, and that goes away if you just run it again.
 * Padding is also what makes the point valid: the 65-byte 0x04‖X‖Y form is
 * fixed-width, and a 64-byte point is rejected by every push service.
 */
$pad = static fn(string $coordinate): string => str_pad($coordinate, 32, "\x00", STR_PAD_LEFT);
$point = "\x04" . $pad($x) . $pad($y);

$encode = static fn(string $value): string => rtrim(strtr(base64_encode($value), '+/', '-_'), '=');

// Prove the pair round-trips before printing it, so a key that cannot sign is
// never pasted into a live .env and discovered at the first job assignment.
$check = openssl_pkey_get_private($privatePem);
if ($check === false || !openssl_sign('vapid-self-test', $signature, $check, OPENSSL_ALGO_SHA256)) {
    fwrite(STDERR, "The generated key could not sign — refusing to print it\n");
    exit(1);
}

echo 'VAPID_PUBLIC_KEY=' . $encode($point) . PHP_EOL;
echo 'VAPID_PRIVATE_KEY=' . $encode($privatePem) . PHP_EOL;
echo 'VAPID_SUBJECT=mailto:support@kynetropo.com' . PHP_EOL;
