<?php
// Due dates, inactive dates and the next paid period.
T::same('one month after 31 January is 28 February', '2026-02-28', Vv::addMonths('2026-01-31', 1));
T::same('one month after 31 January in a leap year', '2028-02-29', Vv::addMonths('2028-01-31', 1));
T::same('twelve months keep the day', '2027-03-15', Vv::addMonths('2026-03-15', 12));

$s = static fn(?string $end, string $today): string => Connections::state('active', $end, $today);
T::same('plan ends in 4 days: active', 'active', $s('2026-06-14', '2026-06-10'));
T::same('plan ends in 3 days: ending soon', 'ending', $s('2026-06-13', '2026-06-10'));
T::same('plan ends today: ending soon', 'ending', $s('2026-06-10', '2026-06-10'));
T::same('plan ended yesterday: expired', 'expired', $s('2026-06-09', '2026-06-10'));
T::same('one day before 3 months after the end: expired', 'expired', $s('2026-03-11', '2026-06-10'));
T::same('3 months after the end: inactive', 'inactive', $s('2026-03-10', '2026-06-10'));
T::same('paid for 12 months, recharged 11 months ago: still active', 'active', $s('2026-07-01', '2026-06-10'));
T::same('no plan date', 'no_plan', $s(null, '2026-06-10'));
T::same('disconnected stays disconnected', 'disconnected', Connections::state('disconnected', '2026-07-01', '2026-06-10'));

T::same('early recharge continues after the plan ends', ['2026-06-16', '2026-07-15'], Connections::nextPeriod('2026-06-15', 1, '2026-06-10'));
T::same('late recharge starts on the day it is paid', ['2026-06-20', '2026-07-19'], Connections::nextPeriod('2026-06-15', 1, '2026-06-20'));
T::same('a carried month follows the old one', ['2026-06-16', '2026-07-15'], Connections::nextPeriod('2026-06-15', 1, '2026-06-20', true));
T::same('six months', ['2026-06-16', '2026-12-15'], Connections::nextPeriod('2026-06-15', 6, '2026-06-10'));

// The same rules on the server's lists.
$c = T::customer(['plan_end' => T::day(-5)]); T::customer(['plan_end' => T::day(-200), 'service' => 'TIC']); T::customer(['plan_end' => T::day(200)]); T::customer(['plan_end' => T::day(2), 'service' => 'TCCL']);
T::same('a customer whose plan ended 5 days ago is expired', 'expired', $c['connections'][0]['state']);
$in = T::get('office', '/admin/customers/inactive');
T::same('only the one that ended 200 days ago is inactive', [T::day(-200)], array_column($in, 'plan_end'));

T::same('money in lakhs', '₹1,23,456.00', Vv::inr(123456)); T::same('small money', '₹45.50', Vv::inr(45.5)); T::same('crores', '₹12,34,56,789.10', Vv::inr(123456789.1));
