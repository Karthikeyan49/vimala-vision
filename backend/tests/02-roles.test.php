<?php
// Who may open what. Every page's address is asked for as every role; the plan's section 4 is the answer.
$may = [
    '/admin/customers' => 'office', '/admin/plans' => 'office accounts', '/admin/tickets' => 'office', '/admin/hubs' => 'office', '/admin/lists' => '', '/admin/settings' => '', '/admin/staff-access' => '', '/admin/employees' => '',
    '/admin/products' => 'store', '/admin/mptv-vendors' => 'store accounts', '/admin/mptv-purchase-orders' => 'store', '/admin/mptv-goods-receipts' => 'store', '/admin/machines' => 'store',
];
foreach ($may as $path => $roles) {
    foreach (['office', 'store', 'accounts', 'tech1'] as $who) {
        $code = T::ask($who, 'GET', $path)['code']; $yes = in_array($who, explode(' ', $roles), true);
        T::ok(($yes ? 'yes' : 'no ') . " $who $path", $code === ($yes ? 200 : 403), $code);
    }
    T::ok("yes owner $path", ($c = T::ask('owner', 'GET', $path)['code']) === 200, $c);
}
T::same('nobody signed in: refused', 401, T::ask('', 'GET', '/admin/customers')['code']);
T::refused('office cannot make itself owner', 'office', '/admin/employees/' . T::$staff['office'], ['name' => 'Office Test', 'phone' => '9000000010', 'staff_role' => 'admin'], 403, '', 'PUT');
T::refused('office cannot add a login', 'office', '/admin/staff-access', ['employee_id' => 1, 'staff_role' => 'admin', 'password' => 'abcdefgh'], 403);
T::refused('store cannot add a customer', 'store', '/admin/customers', ['service' => 'TIC', 'user_ref' => 'X', 'name' => 'X', 'phone' => '9100009999'], 403);
T::refused('a technician cannot raise a ticket for somebody else in the office list', 'tech1', '/admin/tickets', ['kind' => 'office', 'title' => 'x'], 403);
