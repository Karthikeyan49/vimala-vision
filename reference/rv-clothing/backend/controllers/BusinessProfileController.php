<?php
declare(strict_types=1);

/**
 * ST-04 Business Profile — the legal and trade name, GSTIN, PAN, state, address, contacts, bank and UPI,
 * invoice terms and declaration, signatory, financial year and print settings, and the logo. Every
 * printed document reads it (PrintLayout), and GST place of supply reads the state (Gst::businessState).
 *
 *   GET    /business-profile        any signed-in user (prints need it)
 *   PUT    /business-profile        settings.manage; versioned like the business-rules save
 *   POST   /business-profile/logo   settings.manage; multipart `file` (PNG / JPEG / WebP, 300 KB)
 *   DELETE /business-profile/logo   settings.manage
 *
 * The values live in the `settings` table (Settings::EDITABLE); this class adds the cross-field rules
 * (a GSTIN fills the state and PAN, and a state or PAN that disagrees with it is refused).
 */
class BusinessProfileController
{
    public const MAX_LOGO_BYTES = 300 * 1024;
    /** The longest side a stored logo is scaled down to (pixels). */
    private const LOGO_MAX_W = 600;
    private const LOGO_MAX_H = 300;

    /** body field => settings key. */
    private const FIELDS = [
        'legal_name' => 'business_legal_name', 'trade_name' => 'business_name', 'gstin' => 'business_gstin', 'pan' => 'business_pan',
        'state_code' => 'business_state_code', 'address' => 'business_address', 'phone' => 'business_phone', 'email' => 'business_email',
        'website' => 'business_website', 'bank_name' => 'business_bank_name', 'bank_account' => 'business_bank_account',
        'bank_ifsc' => 'business_bank_ifsc', 'bank_branch' => 'business_bank_branch', 'upi_id' => 'business_upi_id',
        'invoice_terms' => 'invoice_terms', 'invoice_declaration' => 'invoice_declaration', 'invoice_footer' => 'invoice_footer',
        'authorised_signatory' => 'authorised_signatory', 'fy_start_month' => 'fy_start_month',
        'print_invoice_copies' => 'print_invoice_copies', 'print_paper' => 'print_paper',
    ];

    // GET /business-profile
    public function show(Request $request): void
    {
        Response::success($this->detail());
    }

    /** The profile as the browser and the prints need it. */
    public static function profile(bool $withLogo = true): array
    {
        $v = fn(string $key, string $default = '') => (string)Settings::get($key, $default);
        $gstin = strtoupper($v('business_gstin'));
        $state = Gst::businessState();
        $out = [
            'legal_name' => $v('business_legal_name'), 'trade_name' => $v('business_name'),
            'print_name' => $v('business_legal_name') !== '' ? $v('business_legal_name') : ($v('business_name') !== '' ? $v('business_name') : 'RV Clothing'),
            'gstin' => $gstin, 'pan' => strtoupper($v('business_pan')) !== '' ? strtoupper($v('business_pan')) : (string)(Gst::panOfGstin($gstin) ?? ''),
            'state_code' => $state, 'state_name' => Gst::stateName($state), 'state_label' => Gst::stateLabel($state),
            'address' => $v('business_address'), 'phone' => $v('business_phone'), 'email' => $v('business_email'), 'website' => $v('business_website'),
            'bank_name' => $v('business_bank_name'), 'bank_account' => $v('business_bank_account'), 'bank_ifsc' => strtoupper($v('business_bank_ifsc')),
            'bank_branch' => $v('business_bank_branch'), 'upi_id' => $v('business_upi_id'),
            'invoice_terms' => $v('invoice_terms'), 'invoice_declaration' => $v('invoice_declaration'), 'invoice_footer' => $v('invoice_footer'),
            'authorised_signatory' => $v('authorised_signatory'),
            'fy_start_month' => Sequence::fyStartMonth(), 'fy_label' => Sequence::fyLabel(),
            'print_invoice_copies' => in_array($v('print_invoice_copies', '1'), ['1', '2', '3'], true) ? (int)$v('print_invoice_copies', '1') : 1,
            'print_paper' => in_array($v('print_paper', 'A4'), ['A4', 'A5'], true) ? $v('print_paper', 'A4') : 'A4',
            'logo_version' => (int)Settings::get('business_logo_file_id', '0'),
            'logo' => null,
        ];
        if ($withLogo) $out['logo'] = self::logoDataUri();
        return $out;
    }

    /** The profile plus the version of each stored value, which the edit form sends back so two people do not overwrite each other. */
    private function detail(): array
    {
        $profile = self::profile();
        $versions = Settings::versions();
        $profile['versions'] = array_intersect_key($versions, array_flip(array_values(self::FIELDS)));
        return $profile;
    }

    // PUT /business-profile
    public function update(Request $request): void
    {
        $in = new Input($request->body());
        $v = [
            'legal_name'  => $in->str('legal_name', false, 200, 'Legal name'),
            'trade_name'  => $in->str('trade_name', true, 200, 'Trade name'),
            'gstin'       => ($g = $in->str('gstin', false, 15, 'GSTIN')) !== null ? strtoupper($g) : null,
            'pan'         => ($p = $in->str('pan', false, 10, 'PAN')) !== null ? strtoupper($p) : null,
            'state_code'  => $in->str('state_code', false, 2, 'State'),
            'address'     => $in->str('address', false, 2000, 'Address'),
            'phone'       => $in->str('phone', false, 60, 'Phone'),
            'email'       => $in->str('email', false, 190, 'Email'),
            'website'     => $in->str('website', false, 190, 'Website'),
            'bank_name'   => $in->str('bank_name', false, 120, 'Bank name'),
            'bank_account' => $in->str('bank_account', false, 30, 'Account number'),
            'bank_ifsc'   => ($i = $in->str('bank_ifsc', false, 11, 'IFSC')) !== null ? strtoupper($i) : null,
            'bank_branch' => $in->str('bank_branch', false, 120, 'Branch'),
            'upi_id'      => $in->str('upi_id', false, 80, 'UPI ID'),
            'invoice_terms'       => $in->str('invoice_terms', false, 2000, 'Terms'),
            'invoice_declaration' => $in->str('invoice_declaration', false, 2000, 'Declaration'),
            'invoice_footer'      => $in->str('invoice_footer', false, 2000, 'Footer'),
            'authorised_signatory' => $in->str('authorised_signatory', false, 120, 'Authorised signatory'),
            'fy_start_month' => $in->int('fy_start_month', false, 1, 12, 'Financial year start'),
            'print_invoice_copies' => $in->enum('print_invoice_copies', ['1', '2', '3'], false, null, 'Invoice copies'),
            'print_paper' => $in->enum('print_paper', ['A4', 'A5'], false, null, 'Paper size'),
        ];
        $versions = $request->input('versions');
        $in->done();

        $values = [];
        foreach (self::FIELDS as $field => $key) {
            if (!array_key_exists($field, $request->body())) continue; // a field not sent is left as it is
            // A choice that must always have a value is left as it is when sent empty.
            if ($v[$field] === null && in_array($field, ['fy_start_month', 'print_invoice_copies', 'print_paper'], true)) continue;
            $values[$key] = $v[$field] ?? '';
        }
        if (!$values) throw AppException::validation(['trade_name' => 'Nothing to save']);
        try {
            Settings::update($values, $request, is_array($versions) ? $versions : []);
        } catch (AppException $e) {
            if ($e->errorCode === 'validation_error' && is_array($e->errors)) {
                $keyToField = array_flip(self::FIELDS);
                $mapped = [];
                foreach ($e->errors as $k => $msg) {
                    $mapped[$keyToField[$k] ?? $k] = $msg;
                }
                throw AppException::validation($mapped);
            }
            throw $e;
        }
        Response::success($this->detail(), 'Business profile saved');
    }

    // POST /business-profile/logo
    public function uploadLogo(Request $request): void
    {
        $upload = $_FILES['file'] ?? null;
        if (!is_array($upload) || is_array($upload['name'] ?? null) || ($upload['error'] ?? UPLOAD_ERR_NO_FILE) === UPLOAD_ERR_NO_FILE) {
            throw AppException::validation(['file' => 'Choose a logo file']);
        }
        if (($upload['error'] ?? 0) !== UPLOAD_ERR_OK) throw AppException::validation(['file' => 'The logo could not be uploaded. Try a smaller file.']);
        if ((int)$upload['size'] > self::MAX_LOGO_BYTES) throw AppException::validation(['file' => 'The logo is larger than ' . (self::MAX_LOGO_BYTES / 1024) . ' KB. Use a smaller picture.']);
        $sniff = FileStore::sniff((string)$upload['tmp_name']);
        if (!$sniff || $sniff['type'] !== 'image') throw AppException::validation(['file' => 'Upload a PNG, JPEG or WebP picture.']);

        $bytes = (string)file_get_contents((string)$upload['tmp_name']);
        $ext = $sniff['ext'];
        // Re-encoded when GD is there: strips metadata and anything that is not pixels, and keeps the stored logo small.
        if (function_exists('imagecreatefromstring') && ($src = @imagecreatefromstring($bytes)) !== false) {
            $w = imagesx($src); $h = imagesy($src);
            $scale = min(1.0, self::LOGO_MAX_W / max(1, $w), self::LOGO_MAX_H / max(1, $h));
            $nw = max(1, (int)round($w * $scale)); $nh = max(1, (int)round($h * $scale));
            $dst = imagecreatetruecolor($nw, $nh);
            $keepsAlpha = $sniff['mime'] !== 'image/jpeg';
            if ($keepsAlpha) {
                imagealphablending($dst, false);
                imagesavealpha($dst, true);
                imagefill($dst, 0, 0, imagecolorallocatealpha($dst, 255, 255, 255, 127));
            } else {
                imagefill($dst, 0, 0, imagecolorallocate($dst, 255, 255, 255));
            }
            imagecopyresampled($dst, $src, 0, 0, 0, 0, $nw, $nh, $w, $h);
            ob_start();
            if ($keepsAlpha) { imagepng($dst, null, 8); $ext = 'png'; } else { imagejpeg($dst, null, 88); $ext = 'jpg'; }
            $out = (string)ob_get_clean();
            if ($out !== '') $bytes = $out;
        }

        $dir = STORAGE_PATH . '/branding';
        if (!is_dir($dir) && !mkdir($dir, 0750, true) && !is_dir($dir)) throw new AppException('Could not prepare the logo folder', 500, 'server_error');
        $version = (int)Settings::get('business_logo_file_id', '0') + 1;
        $name = 'logo-' . $version . '.' . $ext;
        if (file_put_contents($dir . '/' . $name, $bytes) === false) throw new AppException('Could not store the logo', 500, 'server_error');
        @chmod($dir . '/' . $name, 0640);

        try {
            Settings::update(['business_logo_file_id' => (string)$version], $request);
            Audit::log($request, 'logo_changed', 'settings', null, null, ['logo_version' => $version]);
        } catch (Throwable $e) {
            @unlink($dir . '/' . $name);
            throw $e;
        }
        self::removeOldLogos($dir, $name);
        Response::success($this->detail(), 'Logo saved');
    }

    // DELETE /business-profile/logo
    public function removeLogo(Request $request): void
    {
        Settings::update(['business_logo_file_id' => ''], $request);
        Audit::log($request, 'logo_removed', 'settings', null, null, null);
        self::removeOldLogos(STORAGE_PATH . '/branding', '');
        Response::success($this->detail(), 'Logo removed');
    }

    /** The stored logo as a data URI (small by construction), or null. */
    public static function logoDataUri(): ?string
    {
        $version = (int)Settings::get('business_logo_file_id', '0');
        if ($version < 1) return null;
        foreach (glob(STORAGE_PATH . '/branding/logo-' . $version . '.*') ?: [] as $path) {
            if (!preg_match('/\.(png|jpg|webp)$/', $path) || filesize($path) > 2 * self::MAX_LOGO_BYTES) continue;
            $mime = str_ends_with($path, '.png') ? 'image/png' : (str_ends_with($path, '.webp') ? 'image/webp' : 'image/jpeg');
            return 'data:' . $mime . ';base64,' . base64_encode((string)file_get_contents($path));
        }
        return null;
    }

    private static function removeOldLogos(string $dir, string $keep): void
    {
        foreach (glob($dir . '/logo-*') ?: [] as $f) {
            if (basename($f) !== $keep) @unlink($f);
        }
    }
}
