<?php
declare(strict_types=1);

// Server-Teil des Spieltimers. Jeder Timer ist eine Datei in DATA_DIR.
// Der Ordner wird automatisch angelegt, eine Datenbank ist nicht nötig.

const DATA_DIR = __DIR__ . '/daten';
const FILE_GUARD = "<?php exit; ?>\n"; // Direkter Aufruf einer Timer-Datei zeigt nichts an
const ID_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789'; // ohne leicht verwechselbare Zeichen
const ID_LENGTH = 8;
const MAX_AGE_SECONDS = 24 * 60 * 60;
const MAX_TIMERS = 2000;
const MIN_PLAYERS = 2;
const MAX_PLAYERS = 10;
const MIN_SECONDS = 10;
const MAX_SECONDS = 600;
const MAX_NAME_LENGTH = 20;
const DOUBLE_PRESS_MS = 1000;

function nowMs(): int
{
    return (int) floor(microtime(true) * 1000);
}

function respond(int $status, array $data): never
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    header('X-Content-Type-Options: nosniff');
    echo json_encode($data + ['now' => nowMs()], JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
    exit;
}

function fail(int $status, string $message): never
{
    respond($status, ['error' => $message]);
}

function timerPath(mixed $id): string
{
    if (!is_string($id) || !preg_match('/\A[' . ID_CHARS . ']{' . ID_LENGTH . '}\z/', $id)) {
        fail(404, 'Timer nicht gefunden');
    }
    return DATA_DIR . "/$id.php";
}

function intInRange(mixed $value, int $min, int $max): int
{
    if (!is_int($value) || $value < $min || $value > $max) {
        fail(400, 'Ungültiger Wert');
    }
    return $value;
}

function cleanName(mixed $name): string
{
    if (!is_string($name) || !preg_match('//u', $name)) {
        fail(400, 'Ungültiger Name');
    }
    $name = trim(preg_replace('/[\p{Cc}\s]+/u', ' ', $name));
    preg_match('/\A.{0,' . MAX_NAME_LENGTH . '}/u', $name, $match);
    return trim($match[0]);
}

/** Löscht Timer, die seit 24 Stunden nicht benutzt wurden, und zählt die übrigen. */
function cleanUp(): int
{
    $count = 0;
    foreach (glob(DATA_DIR . '/*.php') ?: [] as $file) {
        $modified = @filemtime($file);
        if ($modified !== false && $modified < time() - MAX_AGE_SECONDS) {
            @unlink($file);
        } else {
            $count++;
        }
    }
    return $count;
}

function encodeTimer(array $timer): string
{
    return FILE_GUARD . json_encode($timer, JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
}

function createTimer(mixed $count): array
{
    $count = intInRange($count, MIN_PLAYERS, MAX_PLAYERS);
    if (!is_dir(DATA_DIR) && !@mkdir(DATA_DIR, 0755) && !is_dir(DATA_DIR)) {
        fail(500, 'Der Ordner für die Timer lässt sich nicht anlegen');
    }
    if (cleanUp() >= MAX_TIMERS) {
        fail(503, 'Zurzeit sind zu viele Timer angelegt');
    }
    for ($try = 0; $try < 5; $try++) {
        $id = '';
        for ($i = 0; $i < ID_LENGTH; $i++) {
            $id .= ID_CHARS[random_int(0, strlen(ID_CHARS) - 1)];
        }
        $timer = [
            'id' => $id,
            'rev' => 1,             // steigt bei jeder Änderung
            'names' => array_fill(0, $count, ''),
            'seconds' => 300,       // Zugzeit für den nächsten Zug
            'current' => -1,        // -1: kein Zug gestartet
            'next' => null,         // nach einem Reset: wer beim Start an der Reihe ist
            'turn' => 0,            // steigt bei jedem Zug und bei jedem Reset
            'startedAt' => 0,
            'duration' => 300,      // Zugzeit des laufenden Zuges
        ];
        $handle = @fopen(timerPath($id), 'x');
        if ($handle === false) {
            continue;
        }
        $data = encodeTimer($timer);
        if (fwrite($handle, $data) !== strlen($data) || !fclose($handle)) {
            fail(500, 'Der Timer lässt sich nicht speichern');
        }
        return $timer;
    }
    fail(500, 'Der Timer lässt sich nicht speichern');
}

/** Liest einen Timer. Mit $change wird er unter Dateisperre geändert. */
function withTimer(mixed $id, ?callable $change = null): array
{
    $path = timerPath($id);
    $handle = is_file($path) ? @fopen($path, $change ? 'r+' : 'r') : false;
    if ($handle === false || filemtime($path) < time() - MAX_AGE_SECONDS) {
        fail(404, 'Timer nicht gefunden');
    }
    if (!flock($handle, $change ? LOCK_EX : LOCK_SH)) {
        fail(500, 'Der Timer ist gerade gesperrt');
    }
    $timer = json_decode(substr((string) stream_get_contents($handle), strlen(FILE_GUARD)), true);
    if (!is_array($timer)) {
        fail(500, 'Der Timer ist beschädigt');
    }
    if ($change) {
        $changed = $change($timer);
        if ($changed !== $timer) {
            $changed['rev']++;
            $timer = $changed;
            $data = encodeTimer($timer);
            rewind($handle);
            if (fwrite($handle, $data) !== strlen($data) || !ftruncate($handle, strlen($data))) {
                fail(500, 'Der Timer lässt sich nicht speichern');
            }
            fflush($handle);
        }
    }
    flock($handle, LOCK_UN);
    fclose($handle);
    return $timer;
}

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    respond(200, ['timer' => withTimer($_GET['t'] ?? null)]);
}
if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    fail(405, 'Nicht erlaubt');
}

$input = json_decode((string) file_get_contents('php://input', false, null, 0, 4096), true);
if (!is_array($input)) {
    fail(400, 'Ungültige Anfrage');
}
$id = $input['t'] ?? null;
$accepted = true; // false: Der Druck auf „Weiter“ kam zu spät oder doppelt

switch ($input['action'] ?? null) {
    case 'create':
        $timer = createTimer($input['count'] ?? null);
        break;

    case 'next':
        $turn = $input['turn'] ?? null;
        $timer = withTimer($id, function (array $timer) use ($turn, &$accepted): array {
            $now = nowMs();
            // Tippen zwei Personen fast gleichzeitig, zählt nur der erste Druck
            $tooSoon = $timer['current'] >= 0 && $now - $timer['startedAt'] < DOUBLE_PRESS_MS;
            if ($turn !== $timer['turn'] || $tooSoon) {
                $accepted = false;
                return $timer;
            }
            $timer['current'] = $timer['current'] >= 0
                ? ($timer['current'] + 1) % count($timer['names'])
                : ($timer['next'] ?? 0);
            $timer['next'] = null;
            $timer['turn']++;
            $timer['startedAt'] = $now;
            $timer['duration'] = $timer['seconds'];
            return $timer;
        });
        break;

    case 'reset':
        $timer = withTimer($id, function (array $timer): array {
            if ($timer['current'] >= 0) {
                // Vorschlag: wer regulär als Nächstes dran wäre
                $timer['next'] = ($timer['current'] + 1) % count($timer['names']);
                $timer['current'] = -1;
                $timer['turn']++;
            }
            return $timer;
        });
        break;

    case 'select':
        $index = $input['index'] ?? null;
        $turn = $input['turn'] ?? null;
        $timer = withTimer($id, function (array $timer) use ($index, $turn): array {
            $index = intInRange($index, 0, count($timer['names']) - 1);
            if ($timer['current'] < 0 && $turn === $timer['turn']) {
                $timer['next'] = $index;
            }
            return $timer;
        });
        break;

    case 'name':
        $name = cleanName($input['name'] ?? null);
        $index = $input['index'] ?? null;
        $timer = withTimer($id, function (array $timer) use ($name, $index): array {
            $timer['names'][intInRange($index, 0, count($timer['names']) - 1)] = $name;
            return $timer;
        });
        break;

    case 'seconds':
        $seconds = intInRange($input['seconds'] ?? null, MIN_SECONDS, MAX_SECONDS);
        $timer = withTimer($id, function (array $timer) use ($seconds): array {
            $timer['seconds'] = $seconds;
            return $timer;
        });
        break;

    default:
        fail(400, 'Unbekannte Aktion');
}

respond(200, ['timer' => $timer, 'accepted' => $accepted]);
