<?php
// Send to area: with no account nothing is sent; with the test sender each customer shows sent or failed.
foreach (['owner' => 200, 'office' => 200, 'store' => 403, 'accounts' => 403, 'tech1' => 403] as $who => $code) T::same("$who may" . ($code === 200 ? '' : ' not') . ' open messages', $code, T::ask($who, 'GET', '/admin/messages')['code']);
$area = T::save('office', '/admin/hubs', ['name' => 'Message Area']); $h = $area['id'];
$add = static fn(string $s, string $phone, array $m = []) => T::customer($m + ['service' => $s, 'phone' => $phone, 'hub_id' => $h, 'user_ref' => 'MSG' . $phone, 'plan_end' => T::day(10)]);
$a = $add('RailWire', '9300000001'); $add('TIC', '9300000002'); $add('RailWire', '9300000099'); $old = $add('RailWire', '9300000003', ['plan_end' => Vv::addMonths(T::day(0), -4)]); $none = $add('RailWire', '9300000004');
T::sql("UPDATE customers SET phone = '', phone2 = '' WHERE id = ?", [$none['id']]);
T::sql("INSERT INTO customer_connections (customer_id, service, user_ref, plan_end, hub_id) VALUES (?, 'TCCL', 'MSG-SECOND', ?, ?)", [$a['id'], T::day(5), $h]);

$n = T::get('office', "/admin/messages/count?hub_id=$h"); T::same('four customers, three mobiles: two connections count once, the inactive one is left out', [3, 4, 1], [$n['numbers'], $n['customers'], $n['no_mobile']]);
T::same('only RailWire', 2, T::get('office', "/admin/messages/count?hub_id=$h&service=RailWire")['numbers']); T::same('only BSNL: nobody', 0, T::get('office', "/admin/messages/count?hub_id=$h&service=BSNL")['numbers']);
T::same('no account is set', null, T::get('office', '/admin/messages/setup')['sender']);
$msg = ['hub_id' => $h, 'body' => 'Cable work today from 2 to 4.', 'expected' => 3];
T::refused('without an account nothing is sent', 'office', '/admin/messages', $msg, 409, 'No SMS or WhatsApp account'); T::same('and nothing is stored', 0, (int)T::one('SELECT COUNT(*) FROM area_messages'));

T::sql("INSERT INTO settings (tenant_id, setting_key, setting_value) VALUES (1, 'message_sender', 'fake')");
T::refused('an empty message', 'office', '/admin/messages', ['body' => ' '] + $msg, 422, 'needed'); T::refused('another number than was shown asks first', 'office', '/admin/messages', ['expected' => 5] + $msg, 409, '3 customers will get it now');
$m = T::save('office', '/admin/messages', $msg); T::same('3 people: 2 sent, 1 failed, nobody waits', [3, 2, 1, 0], [$m['people'], $m['sent'], $m['failed'], $m['waiting']]);
$p = T::get('office', "/admin/messages/{$m['id']}/people"); T::same('the failed one is on top, with the reason', ['failed', '9300000099', true], [$p[0]['status'], $p[0]['phone'], $p[0]['error'] !== '']);
T::same('sent ones have their time', 2, count(array_filter($p, static fn($x) => $x['status'] === 'sent' && $x['sent_at'])));
T::refused('the same message again asks first', 'office', '/admin/messages', $msg, 409, 'same message');
T::sql("UPDATE area_message_people SET phone = '9300000098' WHERE message_id = ? AND status = 'failed'", [$m['id']]);
$m = T::save('office', "/admin/messages/{$m['id']}/send", ['failed' => true]); T::same('tried again: now all are sent', [3, 0], [$m['sent'], $m['failed']]);
T::same('nobody got it twice', 1, (int)T::one("SELECT MAX(tries) FROM area_message_people WHERE message_id = ? AND phone <> '9300000098'", [$m['id']]));
T::sql("DELETE FROM settings WHERE setting_key = 'message_sender'"); T::refused('account taken away: nothing more is sent', 'office', "/admin/messages/{$m['id']}/send", ['failed' => true], 409, 'No SMS');
