<?php
// An issue from the call to closed, with two required photos.
$c = T::customer(); $kid = $c['connections'][0]['id'];
$t = T::save('office', '/admin/tickets', ['kind' => 'issue', 'connection_id' => $kid, 'problem' => 'Red light', 'staff' => [T::$staff['tech1'], T::$staff['tech2']]]);
T::same('two people on one ticket', 2, count($t['staff'])); T::same('given to staff at once', 'assigned', $t['status']);
T::refused('three people are refused', 'office', '/admin/tickets', ['kind' => 'office', 'title' => 'x', 'staff' => [T::$staff['tech1'], T::$staff['tech2'], T::$staff['store']]], 422, 'two people');
T::refused('a second open issue asks first', 'office', '/admin/tickets', ['kind' => 'issue', 'connection_id' => $kid, 'problem' => 'Speed issue'], 409, 'already has an open');
$done = ['result' => 'full', 'power_reading' => '-21', 'found' => 'Cut fibre joined'];
T::refused('no photos: cannot finish', 'office', "/admin/tickets/{$t['id']}/finish", $done, 422, 'Two photos are needed');
T::same('issue photo saved', 201, T::ask('office', 'POST', "/admin/tickets/{$t['id']}/photos", ['type' => 'issue'], ['photo' => T::photo()])['code']);
T::refused('one photo: cannot finish', 'office', "/admin/tickets/{$t['id']}/finish", $done, 422, 'the power level is missing');
T::ask('office', 'POST', "/admin/tickets/{$t['id']}/photos", ['type' => 'power'], ['photo' => T::photo()]);
T::refused('the power reading is needed', 'office', "/admin/tickets/{$t['id']}/finish", ['power_reading' => ''] + $done, 422, 'Power reading');
T::refused('a temporary fix needs a reason', 'office', "/admin/tickets/{$t['id']}/finish", ['result' => 'temporary'] + $done, 422, 'Reason');
T::refused('and a later day', 'office', "/admin/tickets/{$t['id']}/finish", ['result' => 'temporary', 'temp_reason' => 'Too dark', 'temp_date' => T::day(0)] + $done, 422, 'tomorrow');
$t = T::save('office', "/admin/tickets/{$t['id']}/finish", ['result' => 'temporary', 'temp_reason' => 'Too dark', 'temp_date' => T::day(1)] + $done);
T::ok('a temporary fix stays open and urgent', $t['status'] === 'accepted' && $t['urgent'] && $t['temp_fix'], $t['status']);
T::refused('new photos are needed for the next visit', 'office', "/admin/tickets/{$t['id']}/finish", $done, 422, 'Two photos are needed');
foreach (['issue', 'power'] as $p) T::ask('office', 'POST', "/admin/tickets/{$t['id']}/photos", ['type' => $p], ['photo' => T::photo()]);
$t = T::save('office', "/admin/tickets/{$t['id']}/finish", $done);
T::ok('fixed fully', $t['status'] === 'fixed' && !$t['temp_fix'], $t['status']);
T::same('the power reading is on the connection', '-21', T::one('SELECT power_level FROM customer_connections WHERE id = ?', [$kid]));
T::same('closed by the office', 'closed', T::save('office', "/admin/tickets/{$t['id']}/close")['status']);
$b = T::customer(['service' => 'BSNL', 'user_ref' => '04177300300']);
T::refused('no collection ticket for BSNL', 'office', '/admin/tickets', ['kind' => 'collection', 'connection_id' => $b['connections'][0]['id']], 422, 'pay online');
$o = T::save('office', '/admin/tickets', ['kind' => 'office', 'title' => 'Clean the store', 'staff' => [T::$staff['store']]]);
T::same('office work needs no customer', null, $o['customer_id']);
