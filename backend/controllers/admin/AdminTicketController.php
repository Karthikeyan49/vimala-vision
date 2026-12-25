<?php
declare(strict_types=1);

/** Tickets as the office sees them. The rules are in helpers/Tickets.php; the phone app uses the same ones. */
class AdminTicketController
{
    public function index(Request $r): void
    {
        [$rows, $page, $counts] = Tickets::list($r);
        Response::paginated($rows, $page, 200, ['counts' => $counts]);
    }

    public function show(Request $r): void { Response::success($this->card($r, (int)$r->param('id'))); }

    /** The ticket, and for a Collection ticket every unpaid month with the exact total. */
    private function card(Request $r, int $id): array
    {
        $t = Tickets::detail($id);
        if ($t['kind'] === 'collection' && $t['connection_id'] && in_array($t['status'], ['new', 'assigned', 'accepted'], true) && Vv::mayAny($r, ['collections', 'recharge_due'])) $t['to_collect'] = Recharges::toCollect((int)$t['connection_id']);
        return $t;
    }

    public function store(Request $r): void
    {
        $b    = $r->body();
        $kind = Vv::oneOf($b, 'kind', 'the kind of ticket', Tickets::KINDS);
        $kid  = Vv::id($b, 'connection_id', 'the customer', $kind !== 'office');
        $k    = $kid ? Connections::one($kid) : null;
        $d = [
            'kind' => $kind, 'connection' => $k, 'staff' => Tickets::readStaff($b), 'due_on' => Vv::date($b, 'due_on', 'Date'), 'urgent' => Vv::flag($b, 'urgent'),
            'note' => Vv::text($b, 'note', 'Note', 1000), 'problem' => '', 'hub_id' => Vv::id($b, 'hub_id', 'an area'),
        ];
        if ($d['due_on'] && $d['due_on'] < date('Y-m-d')) Vv::fail('due_on', 'The date cannot be before today');
        switch ($kind) {
            case 'issue':
                $d['problem'] = $d['title'] = Vv::text($b, 'problem', 'Problem', 120, true);
                break;
            case 'office':
                $d['title'] = Vv::text($b, 'title', 'Work', 200, true);
                break;
            case 'collection':
                if ($k['service'] === 'BSNL') Vv::fail('connection_id', 'BSNL customers pay online themselves, so there is nothing to collect');
                $d['title'] = 'Collect payment';
                break;
            case 'recovery':
                $d['title'] = 'Collect our items';
                break;
            case 'recharge':
                if (!Vv::may($r, 'recharge_due', 'edit')) Response::error('Your role may not give a recharge.', 403);
                $d['more'] = Tickets::readRecharge($b, $k); $d['title'] = 'Recharge now, pay later'; $d['staff'] = [];
                Tickets::assertNoRecharge($kid);
                $say = [];
                if ($k['plan_end'] !== null && $k['plan_end'] > Vv::addDays(date('Y-m-d'), Connections::ENDING_DAYS)) $say[] = 'The plan runs until ' . Vv::show($k['plan_end']) . '.';
                if (($due = Recharges::unpaidOf($kid)) > 0) $say[] = Vv::inr($due) . ' from before is not paid yet.';
                if ($say) Vv::warn($b, implode(' ', $say));
                break;
        }
        if ($kind === 'collection' && !Recharges::toCollect($kid)['months'] && ($a = Recharges::ahead($kid))) Vv::warn($b, 'Nothing is to be collected: it is paid until ' . Vv::show(end($a)['period_end']) . '.');
        if ($k && $kind !== 'recharge') {
            $same = Database::fetch('SELECT ticket_number FROM tickets WHERE connection_id = ? AND kind = ? AND tenant_id = ? AND status IN ' . Tickets::OPEN . ' LIMIT 1', [$kid, $kind, Vv::tenant()]);
            if ($same) Vv::warn($b, "{$k['customer_name']} already has an open " . strtolower(Tickets::KIND_WORDS[$kind]) . " ticket: {$same['ticket_number']}.");
        }
        $id = Tickets::create($r, $d);
        Response::success($this->card($r, $id), 'Ticket saved', 201);
    }

    /** What the call was about can be put right until the ticket is finished. */
    public function update(Request $r): void
    {
        $id = (int)$r->param('id'); $b = $r->body();
        $due = Vv::date($b, 'due_on', 'Date'); $note = Vv::text($b, 'note', 'Note', 1000); $urgent = Vv::flag($b, 'urgent');
        $staff = array_key_exists('staff', $b) ? Tickets::readStaff($b) : null;
        Vv::save(function () use ($r, $id, $b, $due, $note, $urgent, $staff): void {
            $t = Vv::lock('tickets', $id, 'Ticket');
            Tickets::assertOpen($t);
            $new = ['due_on' => $due, 'description' => $note ?: null, 'priority' => $urgent || $t['temp_fix'] ? 'urgent' : 'medium'];
            if ($t['kind'] === 'issue') $new['problem'] = $new['title'] = Vv::text($b, 'problem', 'Problem', 120, true);
            if ($t['kind'] === 'office') $new['title'] = Vv::text($b, 'title', 'Work', 200, true);
            if ($t['kind'] === 'recharge') { if (!Vv::may($r, 'recharge_due', 'edit')) Response::error('Your role may not give a recharge.', 403); $new += Tickets::readRecharge($b, Connections::one((int)$t['connection_id'])); }
            Database::update('tickets', $new, ['id' => $id]);
            Tickets::log($id, 'Details changed', Vv::userName($r));
            if ($staff !== null && $t['kind'] !== 'recharge') Tickets::assign($r, $id, $staff);
        });
        Response::success($this->card($r, $id), 'Ticket saved');
    }

    public function assign(Request $r): void
    {
        $id = (int)$r->param('id');
        Tickets::assign($r, $id, Tickets::readStaff($r->body(), true));
        Response::success($this->card($r, $id), 'Ticket given');
    }

    /** The technician said yes on the phone. */
    public function accept(Request $r): void
    {
        $id = (int)$r->param('id');
        Tickets::accept($r, $id, null);
        Response::success($this->card($r, $id), 'Ticket accepted');
    }

    /** The office finishes a job for somebody whose phone does not work. The same photos are needed. */
    public function finish(Request $r): void
    {
        $id = (int)$r->param('id'); $t = Tickets::row($id); $b = $r->body();
        if ($t['kind'] === 'issue') {
            $done = Tickets::finishIssue($r, $id, $b, $t['staff'][0]['id'] ?? null, false);
            Response::success($this->card($r, $id), $done === 'full' ? 'Ticket fixed' : 'Saved as a temporary fix');
        }
        if ($t['kind'] === 'office') {
            Tickets::finishOffice($r, $id, Vv::text($b, 'found', 'What was done', 255), $t['staff'][0]['id'] ?? null);
            Response::success($this->card($r, $id), 'Work done');
        }
        if ($t['kind'] === 'recovery') {
            Tickets::finishRecovery($r, $id, $b, $t['staff'][0]['id'] ?? null);
            Response::success($this->card($r, $id), 'Saved. The store receives the items under Returns.');
        }
        if ($t['kind'] === 'recharge') {
            if (!Vv::may($r, 'recharge_due', 'edit')) Response::error('Your role may not give a recharge.', 403);
            Tickets::finishRecharge($r, $id, Vv::pastDate($b, 'recharged_on', 'Recharged on'), Vv::date($b, 'period_end', 'New end date'));
            Response::success($this->card($r, $id), 'Recharged. The month stays unpaid until the customer pays.');
        }
        Response::error('Collect the payment to finish this ticket', 409);
    }

    /** What the staff on this ticket have with them. */
    public function held(Request $r): void
    {
        $out = [];
        foreach (Tickets::row((int)$r->param('id'))['staff'] as $s) $out = [...$out, ...Materials::held($s['id'])];
        Response::success($out);
    }

    /** Asks the store for items for this ticket, in the name of the first person on it. */
    public function askItems(Request $r): void
    {
        $id = (int)$r->param('id'); $t = Tickets::row($id); $b = $r->body();
        if (!$t['staff']) Response::error('Give the ticket to staff first', 409);
        Materials::request($r, ['employee_id' => $t['staff'][0]['id'], 'ticket_id' => $id, 'customer_id' => $t['customer_id'], 'connection_id' => $t['connection_id'], 'reason' => 'replacement', 'note' => Vv::text($b, 'note', 'Note', 500)], Materials::readLines($b));
        Tickets::log($id, 'Items asked from the store', Vv::userName($r));
        Response::success($this->card($r, $id), 'Items asked from the store');
    }

    public function close(Request $r): void
    {
        $id = (int)$r->param('id');
        Tickets::close($r, $id);
        Response::success($this->card($r, $id), 'Ticket closed');
    }

    public function reopen(Request $r): void
    {
        $id = (int)$r->param('id');
        Tickets::reopen($r, $id, Vv::text($r->body(), 'reason', 'Reason', 200, true));
        Response::success($this->card($r, $id), 'Ticket opened again');
    }

    public function cancel(Request $r): void
    {
        $id = (int)$r->param('id');
        Tickets::cancel($r, $id, Vv::text($r->body(), 'reason', 'Reason', 200, true));
        Response::success($this->card($r, $id), 'Ticket cancelled');
    }

    public function addNote(Request $r): void
    {
        $id = (int)$r->param('id'); Tickets::row($id);
        Tickets::log($id, Vv::text($r->body(), 'note', 'Note', 1000, true), Vv::userName($r));
        Response::success($this->card($r, $id), 'Note saved', 201);
    }

    public function addPhoto(Request $r): void
    {
        FileStore::assertUploadArrived();
        $id = (int)$r->param('id');
        Tickets::addPhoto($r, $id, (string)$r->input('type', ''));
        Response::success($this->card($r, $id), 'Photo saved', 201);
    }

    public function photo(Request $r): void { Tickets::streamPhoto((int)$r->param('id'), (int)$r->param('photo_id')); }
}
