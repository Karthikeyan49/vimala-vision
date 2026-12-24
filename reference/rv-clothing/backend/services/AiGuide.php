<?php
declare(strict_types=1);

/**
 * The business guide behind AI Chat (backend/ai/guide.json): what the business's words mean (thuni,
 * cut piece, job card, dhobi number …), how to do each task in the app (checked against the screens),
 * where each screen is, and the everyday words — English, Tamil, Tanglish — for each lookup.
 *
 * "How do I issue fabric to a unit?", "where are the fabric rolls?", "what is a job card?" are answered
 * from it directly — exact steps, no AI call, no guessing. Only a how-to the guide does not cover goes
 * to the AI, and then with the guide's closest entries as the only thing it may answer from.
 * (Ported from diamond-fencing; the guide's content is this ERP's.)
 */
class AiGuide
{
    private static ?array $g = null;

    public static function get(): array
    {
        if (self::$g !== null) return self::$g;
        $f = __DIR__ . '/../ai/guide.json';
        if (is_file($f) && is_array($j = json_decode((string)file_get_contents($f), true))) {
            foreach ($j['terms'] ?? [] as $k => $t) {
                $j['terms'][$k]['name'] ??= (string)($t['term'] ?? '');
                $j['terms'][$k]['words'] ??= (array)($t['aliases'] ?? []);
                $j['terms'][$k]['text'] ??= (string)($t['meaning'] ?? '');
            }
            foreach ($j['tasks'] ?? [] as $k => $t) {
                $j['tasks'][$k]['title'] ??= (string)($t['q'] ?? '');
                $j['tasks'][$k]['words'] ??= (array)($t['aliases'] ?? []);
            }
            foreach ($j['menu'] ?? [] as $k => $m) {
                $j['menu'][$k]['menu'] ??= (string)($m['path'] ?? $m['name'] ?? '');
            }
            return self::$g = $j;
        }
        return self::$g = ['terms' => [], 'tasks' => [], 'words' => [], 'menu' => []];
    }

    /**
     * Common Tamil-script words, read as their English-letter forms, so a question typed in Tamil script
     * reaches the same entries as "thuni evlo iruku". (Longer phrases first.)
     */
    private const TAMIL = [
        'ஜாப் கார்டு' => ' work card ', 'வேலை அட்டை' => ' work card ', 'கட்டிங்' => ' cutting ', 'துணி' => ' thuni ', 'ரோல்' => ' roll ',
        'கையிருப்பு' => ' stock iruppu ', 'இருப்பு' => ' stock iruppu ', 'ஸ்டாக்' => ' stock ', 'விற்பனை' => ' sales ', 'விற்றது' => ' sold ',
        'பள்ளி' => ' school ', 'ஸ்கூல்' => ' school ', 'மாணவர்' => ' student ', 'அட்வான்ஸ்' => ' advance ', 'முன்பணம்' => ' advance ',
        'பாக்கி' => ' baaki ', 'கடன்' => ' kadan ', 'வசூல்' => ' vasool ', 'செலவு' => ' selavu ', 'லாபம்' => ' profit ',
        'எவ்வளவு' => ' evlo ', 'எத்தனை' => ' ethana ', 'எப்படி' => ' eppadi ', 'எங்கே' => ' enga ', 'எப்போது' => ' eppo ', 'என்ன' => ' enna ',
        'இன்று' => ' inniku ', 'இன்னைக்கு' => ' inniku ', 'நேற்று' => ' nethu ', 'இந்த மாதம்' => ' indha maasam ', 'மாதம்' => ' maasam ',
        'ஸ்டால்' => ' stall ', 'தையல்' => ' stitching ', 'யூனிட்' => ' unit ', 'டெலிவரி' => ' delivery ', 'பில்' => ' bill ',
    ];

    /** Lower case, letters and digits only, single spaces, padded so " word " matches whole words. */
    public static function norm(string $q): string
    {
        $q = mb_strtolower($q);
        if (preg_match('/\p{Tamil}/u', $q)) $q = strtr($q, self::TAMIL);
        $t = (string)preg_replace('/[^a-z0-9]+/', ' ', $q);
        return ' ' . trim((string)preg_replace('/\s+/', ' ', $t)) . ' ';
    }

    /** Whole-word (or word-start, for stems like "manufactur") match of a phrase. */
    public static function has(string $n, string $phrase): bool {
        $p = trim(self::norm($phrase));
        if ($p === '') return false;
        return str_contains($n, " $p ") || (strlen($p) >= 6 && str_contains($n, " $p"));
    }

    /** The lookups whose everyday words are in the question, best first. */
    public static function tools(string $q): array {
        $n = self::norm($q);
        $hit = [];
        foreach (self::get()['words'] ?? [] as $tool => $words) {
            if ($tool === 'business_overview') continue;
            foreach ($words as $w) if (self::has($n, $w)) { $hit[] = $tool; break; }
        }
        if (!$hit) foreach (self::get()['words']['business_overview'] ?? [] as $w) if (self::has($n, $w)) { $hit[] = 'business_overview'; break; }
        return $hit;
    }

    /** Does the question ask how to do something, where something is, or what a word means? */
    public static function isHelp(string $q): bool {
        $n = self::norm($q);
        if (preg_match('/ (how much|how many|how is|how are|how was|how did|who|whom|which|top|best|total|trend|compare|low|today|yesterday|this month|last month|this week|this year) /', $n)
            && !preg_match('/ (how (do|can|to|should|shall) i|how to|steps?|where (is|to|do|can)) /', $n)) return false;
        return (bool)preg_match('/ (how (do|can|to|should|shall)|how i|where|steps?|procedure|process|epdi|eppadi|epadi|enga|engey|create|make|add|new|record|enter|entry|print|convert|generate|change|edit|delete|cancel|'
            . 'what is|whats|what s|what are|what does|meaning|means|mean|difference|enna|explain) /', $n);
    }

    /** The guide's answer to a how / where / what-is question, or null when it does not cover it. */
    public static function answer(string $q, array $history = []): ?array {
        $best = self::match($q);
        // A vague follow-up ("where to create?") is read with the question before it.
        if ((!$best || $best['score'] < 3) && self::vague($q)) {
            $prev = '';
            foreach (array_reverse($history) as $h) if (($h['role'] ?? '') === 'user' && trim((string)($h['text'] ?? '')) !== '') { $prev = (string)$h['text']; break; }
            if ($prev !== '' && ($m = self::match($prev . ' ' . $q)) && $m['score'] >= 3) $best = $m;
        }
        if (!$best || $best['score'] < 3) return null;
        return self::reply($best, $q);
    }

    /** The language the question is written in: Tamil script, Tanglish (Tamil in English letters) or English. */
    public static function language(string $q): string {
        if (preg_match('/\p{Tamil}/u', $q)) return 'Tamil';
        return preg_match('/ (evlo|evvalavu|enna|ennaa|epdi|eppadi|irukku|iruku|irukka|maasam|masam|baaki|baki|selavu|chelavu|vasool|kadan|yaaru|yaar|inniku|nethu|pona|indha|intha|'
            . 'panna|pannu|pannanum|seiyanum|seiya|sollu|kaattu|kattu|venum|vendum|aachu|aagudhu|ethana|ethanai|ellam|romba|kammi|adhigam|nilluvai|kudukanum|tharanum|varugai|iruppu|kilai|vandhanga|vanthanga|'
            . 'eppo|eppa|varum|varudhu|thuni|kadai|sattai|pavadai|vittu|vitrcha|vikkala|visaraikka|mudinjadha|mudiyala|anuppu|anupu|thevai|therla|therila) /', AiGuide::norm($q))
            ? 'Tanglish' : 'English';
    }

    /** A follow-up with nothing of its own to go on: only help words ("where to create?", "steps?"). */
    public static function vague(string $q): bool {
        return count(array_diff(self::tokens($q), ['create', 'make', 'add', 'new', 'where', 'how', 'steps', 'step', 'procedure', 'process', 'enga', 'engey', 'epdi', 'eppadi',
            'is', 'it', 'there', 'that', 'option', 'button', 'screen', 'page', 'menu', 'then', 'next', 'again', 'what', 'which', 'one', 'place', 'go', 'find', 'see', 'open'])) === 0;
    }

    /** The closest entries for the AI to answer from, when the guide has no exact one. */
    public static function closest(string $q, int $n = 6): array {
        $toks = self::tokens($q);
        $rank = [];
        foreach (self::get()['tasks'] ?? [] as $t) $rank[] = [self::overlap($toks, $t['title'] . ' ' . implode(' ', $t['words'])), ['task' => $t['title'], 'steps' => $t['steps'], 'note' => $t['note'] ?? null]];
        foreach (self::get()['terms'] ?? [] as $t) $rank[] = [self::overlap($toks, $t['name'] . ' ' . implode(' ', $t['words'])), ['term' => $t['name'], 'meaning' => $t['text']]];
        foreach (self::get()['menu'] ?? [] as $m) $rank[] = [self::overlap($toks, $m['menu'] . ' ' . $m['about']), ['screen' => $m['menu'], 'shows' => $m['about']]];
        usort($rank, fn($a, $b) => $b[0] <=> $a[0]);
        return array_map(fn($r) => $r[1], array_slice(array_filter($rank, fn($r) => $r[0] > 0), 0, $n));
    }

    /** Screens a route may link to, with their menu names. */
    public static function screen(string $route): ?string {
        foreach (self::get()['menu'] ?? [] as $m) if ($m['route'] === $route) return $m['menu'];
        return null;
    }

    private const STOP = ['a', 'an', 'the', 'to', 'do', 'i', 'we', 'how', 'can', 'is', 'in', 'of', 'for', 'and', 'or', 'my', 'our', 'what', 'where', 'it', 'on', 'this', 'that', 'me', 'you', 'please', 'pls', 'with', 'from', 'one', 'should', 'shall'];

    private static function tokens(string $q): array {
        return array_values(array_diff(explode(' ', trim(self::norm($q))), self::STOP, ['']));
    }

    private static function overlap(array $toks, string $text): int {
        $t = explode(' ', trim(self::norm($text)));
        return count(array_intersect(array_unique($toks), $t));
    }

    /** The best term or task for the question: a whole phrase counts 3 a word, a shared word 1. */
    private static function match(string $q): ?array {
        $n = self::norm($q);
        $toks = self::tokens($q);
        $wantsMeaning = (bool)preg_match('/ (what is|whats|what s|what are|what does|meaning|means|mean|difference|enna|explain) /', $n)
            && !preg_match('/ (how|where|create|make|add|new|steps?|enga|epdi|eppadi) /', $n);
        $isAction = !$wantsMeaning && (bool)preg_match('/ (how|where|create|make|add|new|issue|record|open|close|print|steps?|enga|epdi|eppadi) /', $n);
        $best = null;
        $score = function (array $words, string $title) use ($n, $toks) {
            $s = 0;
            foreach ($words as $w) if (self::has($n, $w)) $s = max($s, 3 * count(explode(' ', trim(self::norm($w)))));
            return $s + self::overlap($toks, $title);
        };
        foreach (self::get()['tasks'] ?? [] as $t) {
            $s = $score($t['words'], $t['title']) + ($wantsMeaning ? 0 : ($isAction ? 4 : 1));
            if (!$best || $s > $best['score']) $best = ['score' => $s, 'task' => $t];
        }
        foreach (self::get()['terms'] ?? [] as $t) {
            $s = $score($t['words'], $t['name']) + ($wantsMeaning ? 3 : 0);
            if ($s > $best['score']) $best = ['score' => $s, 'term' => $t];
        }
        // "Where is payroll?": a screen by its name.
        if (preg_match('/ (where|enga|engey|open|screen|page|menu) /', $n)) {
            foreach (self::get()['menu'] ?? [] as $m) {
                $name = trim(substr($m['menu'], (int)strrpos($m['menu'], '→') ?: 0), '→ ');
                if (self::has($n, $name) && 3 * count(explode(' ', trim(self::norm($name)))) + 1 > $best['score']) $best = ['score' => 3 * count(explode(' ', trim(self::norm($name)))) + 1, 'menu' => $m];
            }
        }
        return $best;
    }

    private static function reply(array $best, string $q): array {
        $links = [];
        $related = [];
        if (isset($best['menu'])) {
            $m = $best['menu'];
            $text = "It is under **{$m['menu']}** in the menu on the left — {$m['about']}.";
            $links[] = ['label' => 'Open ' . self::short($m['menu']), 'to' => $m['route']];
        } else {
            $term = $best['term'] ?? null;
            $task = $best['task'] ?? self::taskFor($term);
            $lines = [];
            if ($term) $lines[] = "**{$term['name']}** — {$term['text']}";
            if ($task) {
                if ($term) $lines[] = '';
                $lines[] = $term ? "**How to: " . lcfirst($task['title']) . '**' : "**{$task['title']}**";
                foreach ($task['steps'] as $i => $s) $lines[] = ($i + 1) . '. ' . $s;
                if (!$term && !empty($task['note'])) { $lines[] = ''; $lines[] = $task['note']; }
                $links[] = ['label' => self::screen($task['route']) ? 'Open ' . self::short(self::screen($task['route'])) : $task['title'], 'to' => $task['route']];
                $related = !empty($task['followups']) && is_array($task['followups']) ? array_slice($task['followups'], 0, 3) : self::related($task);
            } elseif ($term && !empty($term['route'])) {
                $links[] = ['label' => self::screen($term['route']) ? 'Open ' . self::short(self::screen($term['route'])) : $term['name'], 'to' => $term['route']];
                $related = !empty($term['followups']) && is_array($term['followups']) ? array_slice($term['followups'], 0, 3) : [];
            }
            $text = implode("\n", $lines);
        }
        return ['text' => $text, 'links' => $links, 'followups' => $related];
    }

    private static function short(string $menu): string {
        $p = explode('→', $menu);
        return trim(end($p));
    }

    private static function taskFor(?array $term): ?array {
        if (!$term) return null;
        foreach (self::get()['tasks'] ?? [] as $t) foreach ($term['words'] as $w) if (in_array($w, $t['words'], true) && count(explode(' ', $w)) > 1) return $t;
        if (!empty($term['route'])) {
            foreach (self::get()['tasks'] ?? [] as $t) if (($t['route'] ?? '') === $term['route']) return $t;
        }
        return null;
    }

    /** Two neighbouring tasks ("Make a GST bill" next to "Make a dummy bill") as follow-up questions. */
    private static function related(array $task): array {
        $toks = array_values(array_diff(self::tokens($task['title']), ['make', 'add', 'record', 'see', 'give', 'set', 'up', 'new', 'from', 'send', 'start', 'pay', 'log']));
        $out = [];
        foreach (self::get()['tasks'] ?? [] as $t) {
            if ($t['title'] === $task['title'] || self::overlap($toks, $t['title']) < 1) continue;
            $out[] = 'How do I ' . lcfirst($t['title']) . '?';
            if (count($out) === 3) break;
        }
        return $out;
    }
}
