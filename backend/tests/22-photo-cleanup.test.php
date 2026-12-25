<?php
// Photo clean-up: only job photos, only older than the day, only for the owner. The ticket and its history stay.
foreach (['office', 'store', 'accounts', 'tech1'] as $who) { T::same("$who may not open it", 403, T::ask($who, 'GET', '/admin/photo-cleanup')['code']); T::refused("$who may not remove photos", $who, '/admin/photo-cleanup', ['months' => 6, 'photos' => 0], 403); T::same("$who may not download", 403, T::ask($who, 'GET', '/admin/photo-cleanup/download?month=2020-01')['code']); }
$c = T::customer(); $t = T::save('office', '/admin/tickets', ['kind' => 'issue', 'connection_id' => $c['connections'][0]['id'], 'problem' => 'Red light', 'staff' => [T::$staff['tech1']]]);
foreach (['issue', 'power', 'issue', 'power'] as $type) T::ask('office', 'POST', "/admin/tickets/{$t['id']}/photos", ['type' => $type], ['photo' => T::photo()]);
$ph = array_column(T::$pdo->query("SELECT attachment_id FROM attachments WHERE entity_type = 'ticket' AND entity_id = {$t['id']} ORDER BY attachment_id")->fetchAll(), 'attachment_id');
$cut = Vv::addMonths(T::day(0), -6); $old = static fn(int $id, string $at) => T::sql('UPDATE attachments SET created_at = ? WHERE attachment_id = ?', [$at, $id]);
$old($ph[0], Vv::addDays($cut, -1) . ' 23:59:59'); $old($ph[1], Vv::addDays($cut, -200) . ' 10:00:00'); $old($ph[2], "$cut 00:00:00");
// A bill photo and a staff document, both very old.
$e = T::save('accounts', '/admin/expenses', ['type' => 'Fuel', 'amount' => '1', 'expense_on' => T::day(0), 'account_id' => (int)T::one("SELECT id FROM money_accounts WHERE kind = 'cash'")]);
$e = T::ask('accounts', 'POST', "/admin/expenses/{$e['id']}/photos", [], ['photo' => T::photo()])['data']; T::sql("UPDATE attachments SET created_at = '2020-01-01' WHERE entity_type = 'expense'");
$file = static fn(int $id): string => ROOT_PATH . '/' . T::one('SELECT file_path FROM attachments WHERE attachment_id = ?', [$id]); $paths = array_map($file, $ph); $bill = $file((int)$e['photos'][0]['id']);
T::sql("INSERT INTO attachments (entity_type, entity_id, category, file_path, size_bytes, created_at) VALUES ('employee', ?, 'aadhar_card', 'uploads/none/staff.pdf', 5000, '2020-01-01')", [T::$staff['tech1']]);

$x = T::get('owner', '/admin/photo-cleanup?months=6'); $size = filesize($paths[0]) + filesize($paths[1]);
T::same('two photos are older than 6 months; the one of that very day is not', [2, $size, 1, $cut], [$x['photos'], $x['bytes'], $x['tickets'], $x['before']]); T::same('two months, one download each', 2, count($x['by_month']));
T::same('12 months: one photo', Vv::addDays($cut, -200) < Vv::addMonths(T::day(0), -12) ? 1 : 0, T::get('owner', '/admin/photo-cleanup?months=12')['photos']); T::same('0 months is refused', 422, T::ask('owner', 'GET', '/admin/photo-cleanup?months=0')['code']);
$url = T::$base . '/admin/photo-cleanup/download?months=6&month=' . $x['by_month'][1]['month']; $zip = tempnam(sys_get_temp_dir(), 'vvzip');
file_put_contents($zip, file_get_contents($url, false, stream_context_create(['http' => ['header' => 'Authorization: Bearer ' . T::$token['owner']]])));
$z = new ZipArchive(); $z->open($zip, ZipArchive::CHECKCONS); T::same('the download is a sound .zip with the photo itself', [1, sha1_file($paths[0])], [$z->numFiles, sha1((string)$z->getFromIndex(0))]); T::ok('named after the ticket', str_starts_with((string)$z->getNameIndex(0), $t['ticket_number'] . '/issue-'), $z->getNameIndex(0)); $z->close(); unlink($zip);

$go = ['months' => 6, 'photos' => 2, 'before' => $cut, 'sure' => true];
T::refused('not without the tick', 'owner', '/admin/photo-cleanup', ['sure' => false] + $go, 422, 'Tick'); T::refused('another number than was shown: nothing is removed', 'owner', '/admin/photo-cleanup', ['photos' => 1] + $go, 409, '2 photos now');
T::ok('until now every file is there', is_file($paths[0]) && is_file($paths[1]) && is_file($paths[2]) && is_file($paths[3]));
$r = T::save('owner', '/admin/photo-cleanup', $go); T::same('two removed, none left', [2, $size, 0], [$r['photos'], $r['bytes'], $r['left']]);
T::ok('their files are gone, the newer ones stay', !is_file($paths[0]) && !is_file($paths[1]) && is_file($paths[2]) && is_file($paths[3]));
T::ok('the bill photo stays', is_file($bill)); T::same('it still opens', 200, T::ask('accounts', 'GET', "/admin/expenses/{$e['id']}/photos/{$e['photos'][0]['id']}")['code']);
T::same('the staff document is untouched', 'uploads/none/staff.pdf', T::one("SELECT file_path FROM attachments WHERE entity_type = 'employee' AND category = 'aadhar_card' AND size_bytes = 5000"));
$after = T::get('office', "/admin/tickets/{$t['id']}"); T::same('the ticket stays, with four photos in its list, two of them removed', [4, 2], [count($after['photos']), count(array_filter($after['photos'], static fn($p) => $p['removed']))]); T::same('its history stays', count($t['history']), count($after['history']));
$g = T::ask('office', 'GET', "/admin/tickets/{$t['id']}/photos/{$ph[0]}"); T::same('opening a removed photo says why', [410, true], [$g['code'], str_contains($g['message'], 'clean-up')]);
T::same('the clean-up is kept in a list', 2, T::get('owner', '/admin/photo-cleanup?months=6')['history'][0]['photos']); T::refused('nothing left to remove', 'owner', '/admin/photo-cleanup', ['photos' => 0] + $go, 409, 'nothing to remove');
T::same('6 months before 31 August is 28 February', '2026-02-28', Vv::addMonths('2026-08-31', -6));
