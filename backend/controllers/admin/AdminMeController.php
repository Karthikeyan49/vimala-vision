<?php
declare(strict_types=1);

/**
 * Who is signed in, and what may they do — req.md §5.1.
 *
 * The browser cannot work this out on its own: a staff member's role lives on
 * `employees.staff_role`, never on the JWT or the users row, so /auth/login has
 * no way to report it. The app calls this straight after signing in and uses the
 * answer to decide which navigation to draw.
 *
 * This is a convenience for the UI only. Every route enforces its own access in
 * AdminMiddleware — hiding a nav link has never stopped anybody from typing a
 * URL, and nothing here is trusted server-side.
 */
class AdminMeController
{
    public function show(Request $request): void
    {
        $userType = (string)($request->user['user_type'] ?? '');
        $tenantId = Database::tenantId();

        if ($userType === 'admin') {
            Response::success([
                'user_type' => 'admin',
                'role'      => 'admin',
                'name'      => (string)($request->user['name'] ?? 'Admin'),
                'employee'  => null,
                // What this person may change about themselves. Read here so
                // the profile screen does not have to guess at the address it
                // is signed in with.
                'account'   => self::account((int)($request->user['user_id'] ?? 0)),
                // The owner has everything; sending the full list keeps the
                // browser's rule one line ("is it in my modules?") instead of
                // two, with an admin special case that could drift.
                'modules'   => array_keys(StaffAccess::MODULES),
                // Every module read-write, for the same reason: one rule in the
                // browser, no admin special case to drift out of step.
                'levels'    => array_fill_keys(array_keys(StaffAccess::MODULES), 'edit'),
                // The hours tickets may be RAISED in, and whether they may
                // be raised right now.
                //
                // Answered here rather than from /admin/settings because the
                // people who need it are the people raising tickets, and most
                // of them have no Settings grant — asking there would 403 for
                // exactly the roles the form is for. /admin/me is always
                // allowed, and "what may I do at this moment" is what it is.
                'ticket_window' => [
                    'label'    => Mptv::ticketWindowLabel(),
                    'open_now' => Mptv::withinTicketWindow(),
                ],
            ]);
            return;
        }

        $employee = Database::fetch(
            'SELECT e.id, e.name, e.staff_role, e.hub_id, h.name AS hub_name
               FROM employees e
               LEFT JOIN hubs h ON h.id = e.hub_id AND h.tenant_id = e.tenant_id
              WHERE e.user_id = ? AND e.tenant_id = ? LIMIT 1',
            [(int)($request->user['user_id'] ?? 0), $tenantId]
        );

        // The guard already proved this person has a usable role, so a miss here
        // means the employee record was unlinked or deactivated mid-session.
        if (!$employee) {
            Response::error('No active staff record is linked to this login.', 403);
        }

        $role   = (string)$employee['staff_role'];
        $userId = (int)($request->user['user_id'] ?? 0);

        Response::success([
            'user_type' => 'employee',
            'role'      => $role,
            'name'      => (string)$employee['name'],
            // What this role may open, as the owner has it set. The sidebar is
            // drawn from this rather than from a copy of the rules in the
            // browser, so the menu cannot disagree with what the server allows.
            // A Field Technician has no menu — their portal is fixed — so the
            // list is empty for them and nothing reads it.
            // Per person where the owner has set one up (migration 138),
            // otherwise per role. The browser asks one question and gets one
            // answer; which of the two tables it came from is not its business.
            'modules'   => StaffAccess::isConfigurableRole($role) ? StaffAccess::grantedForUser($userId, $role) : [],
            // module_key => 'view'|'edit'. The page opens on either, so the
            // sidebar still reads `modules`; this is what lets a page grey out
            // the buttons it knows the server will refuse, instead of offering
            // a Delete that always ends in a 403.
            'levels'    => StaffAccess::isConfigurableRole($role) ? StaffAccess::levelsForUser($userId, $role) : [],
                // The hours tickets may be RAISED in, and whether they may
                // be raised right now.
                //
                // Answered here rather than from /admin/settings because the
                // people who need it are the people raising tickets, and most
                // of them have no Settings grant — asking there would 403 for
                // exactly the roles the form is for. /admin/me is always
                // allowed, and "what may I do at this moment" is what it is.
                'ticket_window' => [
                    'label'    => Mptv::ticketWindowLabel(),
                    'open_now' => Mptv::withinTicketWindow(),
                ],
            'account'   => self::account($userId),
            'employee'  => [
                'id'       => (int)$employee['id'],
                'hub_id'   => $employee['hub_id'] !== null ? (int)$employee['hub_id'] : null,
                'hub_name' => $employee['hub_name'],
                // Every hub this person covers, primary first.
                //
                // A field technician can be mapped to several (employee_hubs),
                // and the portal header had only the primary to show — so a
                // technician working three hubs was told, on every screen, that
                // they belonged to one.
                'hubs'     => self::hubsFor((int)$employee['id'], $employee['hub_id'] !== null ? (int)$employee['hub_id'] : 0),
            ],
        ]);
    }

    /**
     * The hubs one employee covers — the primary first, then the rest.
     *
     * `employees.hub_id` is the primary and `employee_hubs` holds the others;
     * a row can appear in both, so the primary is taken once and the join
     * supplies whatever else is mapped.
     */
    private static function hubsFor(int $employeeId, int $primaryHubId): array
    {
        $rows = Database::fetchAll(
            'SELECT h.id, h.name, h.hub_code
               FROM employee_hubs eh
               JOIN hubs h ON h.id = eh.hub_id AND h.tenant_id = eh.tenant_id
              WHERE eh.employee_id = ? AND eh.tenant_id = ?',
            [$employeeId, Database::tenantId()]
        );

        $out  = [];
        $seen = [];
        if ($primaryHubId > 0) {
            foreach ($rows as $row) {
                if ((int)$row['id'] !== $primaryHubId) continue;
                $out[] = ['id' => $primaryHubId, 'name' => (string)$row['name'], 'hub_code' => (string)$row['hub_code']];
                $seen[$primaryHubId] = true;
            }
            if (!isset($seen[$primaryHubId])) {
                $hub = Database::fetch(
                    'SELECT id, name, hub_code FROM hubs WHERE id = ? AND tenant_id = ? LIMIT 1',
                    [$primaryHubId, Database::tenantId()]
                );
                if ($hub) {
                    $out[] = ['id' => $primaryHubId, 'name' => (string)$hub['name'], 'hub_code' => (string)$hub['hub_code']];
                    $seen[$primaryHubId] = true;
                }
            }
        }
        foreach ($rows as $row) {
            $id = (int)$row['id'];
            if (isset($seen[$id])) continue;
            $out[] = ['id' => $id, 'name' => (string)$row['name'], 'hub_code' => (string)$row['hub_code']];
            $seen[$id] = true;
        }
        return $out;
    }

    /**
     * The two things a person may change about their own login.
     *
     * A login with no email of its own carries a synthesised
     * `<phone>@noemail.vimalavision.local` address, because /auth/login looks up by
     * email and a blank column would match every such account. That address is
     * plumbing, not something anybody typed, so it reads back as empty — see
     * AdminStaffAccessController, which spells the same rule.
     */
    private static function account(int $userId): array
    {
        $row = Database::fetch(
            'SELECT email, phone FROM users WHERE user_id = ? AND tenant_id = ? LIMIT 1',
            [$userId, Database::tenantId()]
        );
        $email = (string)($row['email'] ?? '');
        return [
            'email' => str_ends_with($email, '@noemail.vimalavision.local') ? '' : $email,
            'phone' => (string)($row['phone'] ?? ''),
        ];
    }

    /*
     * There is no update() here any more.
     *
     * It let a signed-in user change the email address and phone number they
     * sign in with. The screens that called it are gone at the client's
     * request, and an endpoint nobody calls is not the same as a capability
     * nobody has: a hand-written PUT would still have moved an account onto
     * any address its holder chose. So the method and its route are both
     * removed, and the router answers 404.
     *
     * The sign-in identifier is now set only where accounts are administered —
     * User Management. That is the whole trade: somebody whose number was
     * mistyped on their first day cannot fix it themselves, and in exchange a
     * login's identity is only ever changed by somebody who administers
     * logins.
     *
     * changePassword() below stays, because the alternative is telling
     * somebody else what to set your password to.
     */

    /**
     * Change your own password.
     *
     * The current one is asked for even though the session already proves who
     * this is: a screen left signed in on a shared desk is the ordinary way an
     * account is taken over, and knowing the old password is the one thing the
     * person walking past does not.
     *
     * The confirmation is checked here as well as in the browser. A typo in a
     * password nobody can read back locks the person out of their own account,
     * and "the client checked it" is not a reason to skip the check that
     * actually protects them.
     */
    public function changePassword(Request $request): void
    {
        $userId = (int)($request->user['user_id'] ?? 0);
        $body   = $request->body();

        $currentPassword = (string)($body['current_password'] ?? '');
        $password        = (string)($body['password'] ?? '');
        $confirmation    = (string)($body['password_confirmation'] ?? '');

        if ($currentPassword === '') Response::error('Enter your current password', 422);
        if ($password === '')        Response::error('Enter a new password', 422);
        if (strlen($password) < 8)   Response::error('A password must be at least 8 characters', 422);
        if ($password !== $confirmation) {
            Response::error('The two new passwords do not match', 422);
        }
        if ($password === $currentPassword) {
            Response::error('The new password is the same as the current one', 422);
        }

        // findById() strips the hash — this is the one place that needs it.
        $row = Database::fetch(
            'SELECT password_hash FROM users WHERE user_id = ? AND tenant_id = ? LIMIT 1',
            [$userId, Database::tenantId()]
        );
        if (!$row) Response::error('Your login could not be found', 404);

        if (!User::verifyPassword($currentPassword, (string)$row['password_hash'])) {
            Response::error('That is not your current password', 403);
        }

        User::updatePassword($userId, $password);

        // This device deliberately stays signed in. Signing somebody out of the
        // screen they just used correctly reads as the change having failed.
        // Every OTHER device is signed out: a password is changed because
        // somebody else may know it, and they must not stay in on the old one.
        DeviceSessions::endAll($userId, 'password_changed', DeviceSessions::idFromToken($request->bearerToken()));
        Response::success(null, 'Your password is changed');
    }
}
