#!/usr/bin/env python3
"""Drive the installed package on an isolated X server with a synthetic Claude CLI."""
import hashlib
import csv
import io
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time

root, evidence = map(lambda value: Path(value).resolve(), sys.argv[1:3])
root.mkdir(parents=True, exist_ok=True)
evidence.mkdir(parents=True, exist_ok=True)
project = Path(tempfile.mkdtemp(prefix='tui-', dir='/tmp'))
fixture_log = evidence / 'fixture.jsonl'
cli = root / 'fixture-claude'
cli.write_text(r'''#!/usr/bin/env node
const fs = require('fs');
const crypto = require('crypto');
const path = FIXTURE_LOG;
const release = RELEASE_PATH;
const stat = fs.readFileSync('/proc/self/stat', 'utf8').split(') ')[1].split(' ');
const note = (event, extra = {}) => fs.appendFileSync(path, JSON.stringify({event, pid: process.pid,
  ppid: process.ppid, pgid: Number(stat[2]), session: Number(stat[3]), at: Date.now(), ...extra})+'\n');
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('2.0.0 (Claude Code)'); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'status') { console.log(JSON.stringify({loggedIn:true,authMethod:'claude.ai'})); process.exit(0); }
note('started');
process.on('SIGTERM', () => note('sigterm'));
let input = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', chunk => input += chunk);
process.stdin.on('end', () => {
  if (!input.trim()) { note('empty_input'); process.exit(0); }
  const title = input.includes('Write a title for a chat that starts with the user');
  const stalled = !title && input.includes('FIXTURE_STALL');
  const slow = !title && !stalled && input.includes('FIXTURE_SLOW');
  const purpose = title ? 'title' : stalled ? 'stall' : slow ? 'slow' : 'first';
  note(`${purpose}_received`, {prompt_sha256: crypto.createHash('sha256').update(input).digest('hex'), argv: args});
  const out = obj => process.stdout.write(JSON.stringify(obj)+'\n');
  const text = title ? 'Fixture task' : stalled ? 'FIXTURE_STALL_COMPLETE' : slow ? `FIXTURE_PARTIAL_PID_${process.pid}` : 'FIXTURE_RECEIPT';
  const begin = () => {
    out({type:'stream_event',event:{type:'message_start',message:{role:'assistant',content:[]}}});
    out({type:'stream_event',event:{type:'content_block_start',index:0,content_block:{type:'text',text:''}}});
    out({type:'stream_event',event:{type:'content_block_delta',index:0,delta:{type:'text_delta',text}}});
    note(`${purpose}_partial`);
  };
  if (!stalled) begin();
  const finish = () => {
    if (stalled) begin();
    out({type:'stream_event',event:{type:'content_block_stop',index:0}});
    out({type:'stream_event',event:{type:'message_stop'}});
    out({type:'assistant',message:{content:[{type:'text',text}]}});
    out({type:'result',subtype:'success',is_error:false,result:text,usage:{input_tokens:1,output_tokens:1}});
    note(`${purpose}_completed`); process.exit(0);
  };
  if (slow || stalled) {
    const timer = setInterval(() => { if (fs.existsSync(release)) { clearInterval(timer); finish(); } }, 100);
  } else setTimeout(finish, 50);
});
'''.replace('FIXTURE_LOG', json.dumps(str(fixture_log))).replace('RELEASE_PATH', json.dumps(str(root / 'release-slow'))))
cli.chmod(0o700)
env = {name: os.environ[name] for name in ('DISPLAY', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS') if name in os.environ}
env['PATH'] = '/usr/local/bin:/usr/bin:/bin'
env.update({'HOME': str(root / 'home'), 'XDG_CONFIG_HOME': str(root / 'config'),
            'XDG_DATA_HOME': str(root / 'data'), 'XDG_CACHE_HOME': str(root / 'cache'),
            'PI_CODING_AGENT_DIR': str(root / 'pi'), 'WORKBENCH_RUNTIME': str(root / 'runtime'),
            'WORKBENCH_CLAUDE': str(cli), 'GSETTINGS_BACKEND': 'memory',
            'LIBGL_ALWAYS_SOFTWARE': '1', 'WEBKIT_DISABLE_COMPOSITING_MODE': '1', 'GDK_BACKEND': 'x11'})
for name in ('HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'PI_CODING_AGENT_DIR', 'WORKBENCH_RUNTIME'):
    Path(env[name]).mkdir(parents=True, exist_ok=True)
(Path(env['PI_CODING_AGENT_DIR']) / 'settings.json').write_text(json.dumps({'cacheWarming': 'off'}))
(evidence / 'fixture-settings.json').write_text(json.dumps({'cacheWarming': 'off'}, indent=2))
log = (evidence / 'desktop.log').open('wb')
app = None

def run(*args):
    return subprocess.run(args, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True).stdout.strip()

def screenshot(name):
    frame = evidence / f'{name}.png'
    subprocess.run(['import', '-window', 'root', str(frame)], check=True)
    text = subprocess.run(['tesseract', str(frame), 'stdout'], check=True, capture_output=True, text=True).stdout
    (evidence / f'{name}.txt').write_text(text)
    return text

def crop_ocr(name, geometry, frame='09-reopened-chat'):
    cropped = evidence / f'{name}-crop.png'
    subprocess.run(['convert', str(evidence / f'{frame}.png'), '-crop', geometry,
                    '+repage', '-resize', '200%', str(cropped)], check=True)
    text = subprocess.run(['tesseract', str(cropped), 'stdout', '--psm', '6'], check=True, capture_output=True, text=True).stdout
    (evidence / f'{name}-crop.txt').write_text(text)
    return re.sub(r'[^a-z0-9]', '', text.lower())

def wait_stall_banner(timeout=170):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        screenshot('10-stalled')
        text = crop_ocr('10-stall-banner', '700x240+290+330', '10-stalled')
        if 'retry' in text and ('noreply' in text or '2minutes' in text):
            return
        time.sleep(1)
    raise AssertionError('stalled banner or Retry was not recognized; inspect the retained frame and crop')

def click_ocr_word(frame, word, x_offset=0, y_offset=0, scale=1):
    result = subprocess.run(['tesseract', str(evidence / f'{frame}.png'), 'stdout', '--psm', '11', 'tsv'],
                            check=True, capture_output=True, text=True)
    (evidence / f'{frame}.tsv').write_text(result.stdout)
    matches = [row for row in csv.DictReader(io.StringIO(result.stdout), delimiter='\t')
               if row['text'].strip().lower() == word.lower()]
    if len(matches) != 1:
        raise AssertionError(f'{frame}: expected one visible {word} button, got {len(matches)} OCR matches')
    row = matches[0]
    click(x_offset + (int(row['left']) + int(row['width']) // 2) // scale,
          y_offset + (int(row['top']) + int(row['height']) // 2) // scale)

def wait_screen(name, predicate, timeout=60):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        text = screenshot(name)
        if predicate(text.lower()):
            return text
        time.sleep(1)
    raise AssertionError(f'{name}: expected screen did not appear; see screenshot and OCR')

def events():
    if not fixture_log.exists():
        return []
    lines = fixture_log.read_text().splitlines(keepends=True)
    return [json.loads(line) for line in lines if line.endswith('\n')]

def wait_event(event, timeout=60):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if any(item['event'] == event for item in events()):
            return
        time.sleep(.2)
    raise AssertionError(f'fixture did not record {event}')

def read_state():
    return json.loads((root / 'runtime' / 'state.json').read_text())

def transcript(chat_id):
    directory = root / 'runtime' / 'native-v1' / chat_id
    rows = []
    for path in directory.glob('*.jsonl') if directory.exists() else []:
        for line in path.read_text().splitlines(keepends=True):
            if line.endswith('\n'):
                rows.append(json.loads(line))
    return rows

def click(x, y):
    run('xdotool', 'mousemove', str(x), str(y), 'click', '1')

def type_text(text):
    run('xdotool', 'type', '--clearmodifiers', '--delay', '25', '--', text)

def paste_text(text):
    subprocess.run(['xclip', '-selection', 'clipboard'], input=text, text=True, check=True, stdout=subprocess.DEVNULL)
    run('xdotool', 'key', '--clearmodifiers', 'ctrl+v')

def launch():
    global app
    app = subprocess.Popen(['/usr/bin/tiller'], env=env, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
    end = time.monotonic() + 60
    while time.monotonic() < end:
        if app.poll() is not None:
            raise AssertionError(f'installed desktop exited: {app.returncode}')
        result = subprocess.run(['xdotool', 'search', '--onlyvisible', '--pid', str(app.pid)], capture_output=True, text=True)
        windows = result.stdout.split()
        if windows:
            window = windows[0]
            if int(run('xdotool', 'getwindowpid', window)) != app.pid:
                raise AssertionError('desktop window PID did not match the installed executable')
            if not Path(f'/proc/{app.pid}/exe').samefile('/usr/bin/tiller'):
                raise AssertionError('desktop PID is not running the installed package executable')
            digest = hashlib.sha256(Path('/usr/bin/tiller').read_bytes()).hexdigest()
            with (evidence / 'window.txt').open('a') as identity:
                identity.write(f'pid={app.pid} window={window} installed_sha256={digest}\n')
            run('xdotool', 'windowmove', window, '0', '0')
            run('xdotool', 'windowsize', window, '1360', '860')
            run('xdotool', 'windowfocus', '--sync', window)
            return
        time.sleep(.2)
    raise AssertionError('installed desktop window did not appear')

try:
    launch()
    wait_screen('01-home', lambda text: 'no project yet' in text)
    click(478, 146)
    wait_screen('02-project-dialog', lambda text: 'project folder' in text)
    click(550, 360)
    paste_text(str(project))
    time.sleep(1)
    screenshot('02-project-entered')
    click(892, 558)
    wait_screen('03-project', lambda text: 'what do you want to do' in text)
    click(640, 264)
    wait_screen('04-models', lambda text: 'sonnet' in text)
    click(720, 420)
    wait_screen('04-selected-model', lambda text: 'sonnet' in text)
    click(540, 190)
    type_text('FIXTURE_FIRST')
    run('xdotool', 'key', 'Return')
    wait_event('first_completed')
    wait_event('title_completed')
    title_requests = [item for item in events() if item['event'] == 'title_received']
    if len(title_requests) != 1 or '--model' not in title_requests[0]['argv'] or title_requests[0]['argv'][title_requests[0]['argv'].index('--model') + 1] != 'haiku':
        raise AssertionError('the independent title request was not identified as the fixture Haiku call')
    wait_screen('05-first-receipt', lambda text: 'fixture_receipt' in text or 'fixture receipt' in text)
    before_state = read_state()
    if len(before_state.get('chats', [])) != 1:
        raise AssertionError('fixture must contain exactly one chat')
    chat = before_state['chats'][0]
    if chat.get('model_id') != 'sonnet':
        raise AssertionError('fixture is not using the synthetic Sonnet CLI')
    chat_id = chat['id']
    linked_runs = [run['id'] for run in before_state.get('runs', []) if run.get('chat_id') == chat_id]
    if len(linked_runs) != 1:
        raise AssertionError('fixture must have exactly one run linked to the chat')
    run_id = linked_runs[0]
    before_run = next(run for run in before_state['runs'] if run['id'] == run_id)
    usage = before_run.get('context_usage', [])
    if not usage or usage[-1].get('runtime_settings', {}).get('cache_warming') != 'off':
        raise AssertionError('cache-warming isolation setting was not observed in the run receipt')
    if before_run.get('stopIntent') or before_run.get('stop_intent'):
        raise AssertionError('fixture already has an unresolved Stop intent')
    prior_requests = {message.get('request_id') for message in chat.get('messages', []) if message.get('request_id')}
    click(450, 716)
    type_text('FIXTURE_SLOW')
    run('xdotool', 'key', 'Return')
    wait_event('slow_partial')
    deadline = time.monotonic() + 15
    slow_message = None
    native_user = None
    while time.monotonic() < deadline:
        selected = next(item for item in read_state()['chats'] if item['id'] == chat_id)
        new_inputs = [message for message in selected.get('messages', []) if message.get('speaker') == 'You'
                      and message.get('request_id') and message['request_id'] not in prior_requests]
        users = [entry for entry in transcript(chat_id) if entry.get('type') == 'message'
                 and entry.get('message', {}).get('role') == 'user'
                 and any(part.get('text') == 'FIXTURE_SLOW' for part in entry['message'].get('content', []) if isinstance(part, dict))]
        if len(new_inputs) == 1 and len(users) == 1:
            slow_message = new_inputs[0]
            native_user = users[0]
            break
        time.sleep(.2)
    if slow_message is None:
        raise AssertionError('could not bind the slow request to its durable chat entry')
    (evidence / 'slow-identity.json').write_text(json.dumps({'chat_id': chat_id, 'run_id': run_id,
        'request_id': slow_message['request_id'], 'native_entry': native_user['id']}, indent=2))
    wait_screen('06-before-escape', lambda text: 'fixture_partial' in text or 'fixture partial' in text)
    click(450, 716)
    run('xdotool', 'key', 'Escape')
    deadline = time.monotonic() + 35
    after = ''
    assistant = None
    while time.monotonic() < deadline:
        after = screenshot('07-after-escape').lower()
        replies = [entry for entry in transcript(chat_id) if entry.get('type') == 'message'
                   and entry.get('parentId') == native_user['id'] and entry.get('message', {}).get('role') == 'assistant']
        if len(replies) == 1:
            assistant = replies[0]
        if assistant or 'cancelled the linked run' in after or 'canceled the linked run' in after:
            break
        time.sleep(.5)
    if assistant is None:
        raise AssertionError('Escape produced no matching persisted assistant settlement; see UI feedback')
    message = assistant['message']
    reply_text = ''.join(part.get('text', '') for part in message.get('content', []) if isinstance(part, dict))
    match = re.search(r'FIXTURE_PARTIAL_PID_(\d+)', reply_text)
    if not match:
        raise AssertionError('matching assistant settlement lacks the fixture PID marker')
    slow_pid = int(match.group(1))
    if not any(item['event'] == 'slow_received' and item['pid'] == slow_pid for item in events()):
        raise AssertionError('settled assistant PID is not a recorded fixture request')
    try:
        proc = Path(f'/proc/{slow_pid}')
        process_state = proc.joinpath('stat').read_text().split(') ', 1)[1].split(' ', 1)[0]
        provider_alive = str(cli).encode() in proc.joinpath('cmdline').read_bytes()
    except FileNotFoundError:
        process_state = 'gone'
        provider_alive = False
    observed_signal = any(item['event'] == 'sigterm' and item['pid'] == slow_pid for item in events())
    (evidence / 'stop-observation.json').write_text(json.dumps({'slow_pid': slow_pid, 'provider_alive': provider_alive, 'process_state': process_state,
        'assistant_entry': assistant['id'], 'parent_entry': assistant['parentId'], 'stop_reason': message.get('stopReason'),
        'fixture_sigterm': observed_signal}, indent=2))
    if 'cancelled the linked run' in after or 'canceled the linked run' in after:
        raise AssertionError(f'UI claimed the linked run was cancelled; fixture provider alive={provider_alive}')
    if message.get('stopReason') != 'aborted':
        raise AssertionError('the correlated assistant settlement did not report an aborted reply')
    if provider_alive:
        raise AssertionError('Pi persisted an aborted reply while its exact fixture provider PID was alive')
    if process_state not in ('gone', 'Z'):
        raise AssertionError('the fixture PID exists but its process identity could not be established')
    if len([item for item in events() if item['event'] == 'slow_received']) != 1:
        raise AssertionError('Multiple provider inputs contained the slow prompt; their purposes need classification')
    click(450, 716)
    type_text('FIXTURE_UNSENT_DRAFT')
    wait_screen('07-unsent-draft', lambda text: 'fixture_unsent_draft' in text or 'fixture unsent draft' in text)
    os.killpg(app.pid, signal.SIGTERM)
    app.wait(timeout=15)
    app = None
    launch()
    wait_screen('08-reopened', lambda text: 'fixture' in text)
    click(115, 300)
    after_restart = wait_screen('09-reopened-chat', lambda text: 'fixture_partial' in text or 'fixture partial' in text)
    if 'fixture_partial' not in after_restart.lower() and 'fixture partial' not in after_restart.lower():
        raise AssertionError('partial provider output was not visible after reopening')
    crop_deadline = time.monotonic() + 20
    while True:
        screenshot('09-reopened-chat')
        first_visible = 'fixturefirst' in crop_ocr('09-first', '700x260+290+160')
        draft_visible = 'fixtureunsentdraft' in crop_ocr('09-draft', '670x100+296+690')
        if first_visible and draft_visible:
            break
        if time.monotonic() >= crop_deadline:
            raise AssertionError('original request or unsent draft was not visible after reopening')
        time.sleep(.5)
    if len([item for item in events() if item['event'] == 'slow_received']) != 1:
        raise AssertionError('Reopening introduced another unclassified slow-containing invocation')
    click(450, 716)
    run('xdotool', 'key', '--clearmodifiers', 'ctrl+a')
    type_text('FIXTURE_STALL')
    run('xdotool', 'key', 'Return')
    wait_event('stall_received')
    stall_pid = next(item['pid'] for item in events() if item['event'] == 'stall_received')
    wait_stall_banner()
    click_ocr_word('10-stall-banner-crop', 'Retry', 290, 330, 2)
    wait_screen('11-retry-refused', lambda text: 'cannot safely identify' in text or 'no work was stopped or retried' in text, timeout=20)
    time.sleep(5)
    if len([item for item in events() if item['event'] == 'stall_received']) != 1:
        raise AssertionError('stalled Retry led to multiple unclassified provider inputs')
    if any(item['event'] == 'sigterm' and item['pid'] == stall_pid for item in events()):
        raise AssertionError('stalled Retry signalled the provider despite reporting refusal')
    try:
        if str(cli).encode() not in Path(f'/proc/{stall_pid}/cmdline').read_bytes():
            raise AssertionError('stalled fixture process identity changed before release')
    except FileNotFoundError as error:
        raise AssertionError('stalled fixture exited before release') from error
    (root / 'release-slow').touch()
    wait_event('stall_completed')
    wait_screen('12-stall-complete', lambda text: 'fixture_stall_complete' in text or 'fixture stall complete' in text)
    deadline = time.monotonic() + 20
    stall_reply = None
    while time.monotonic() < deadline:
        rows = transcript(chat_id)
        users = [entry for entry in rows if entry.get('type') == 'message' and entry.get('message', {}).get('role') == 'user'
                 and any(part.get('text') == 'FIXTURE_STALL' for part in entry['message'].get('content', []) if isinstance(part, dict))]
        replies = [entry for entry in rows if len(users) == 1 and entry.get('parentId') == users[0]['id']
                   and entry.get('message', {}).get('role') == 'assistant']
        if len(replies) == 1:
            stall_reply = replies[0]
            break
        time.sleep(.2)
    if stall_reply is None or stall_reply['message'].get('stopReason') != 'stop' or not any(
        part.get('text') == 'FIXTURE_STALL_COMPLETE' for part in stall_reply['message'].get('content', []) if isinstance(part, dict)):
        raise AssertionError('the original stalled request did not save its completed receipt')
    (evidence / 'stall-receipt.json').write_text(json.dumps({'fixture_pid': stall_pid, 'entry': stall_reply}, indent=2))
    if len([item for item in events() if item['event'] == 'stall_received']) != 1:
        raise AssertionError('multiple fixture inputs contained the stall marker; their purposes need classification')
    os.killpg(app.pid, signal.SIGTERM)
    app.wait(timeout=15)
    app = None
    launch()
    wait_screen('13-second-reopen', lambda text: 'fixture' in text)
    click(115, 300)
    wait_screen('14-stall-reopened', lambda text: 'fixture_stall_complete' in text or 'fixture stall complete' in text)
    if not any(entry.get('id') == stall_reply['id'] and entry.get('message', {}).get('stopReason') == 'stop' for entry in transcript(chat_id)):
        raise AssertionError('completed stalled-request receipt did not survive reopening')
    if len([item for item in events() if item['event'] == 'stall_received']) != 1:
        raise AssertionError('an additional stall-containing fixture input appeared after reopening')
    (evidence / 'outcome.txt').write_text(f'Controlled warming-off profile: Escape produced a correlated Pi-aborted receipt; the exact fixture PID state was {process_state}; partial output and an unsent draft appeared after restart. Stalled solo Retry visibly refused; no additional stall-containing fixture input appeared during the bounded observation and reopen. Releasing the original fixture completed it and its receipt survived restart. This does not establish descendant or real-provider termination, or successful Retry.\n')
finally:
    try:
        screenshot('final')
    except Exception:
        pass
    if app is not None and app.poll() is None:
        os.killpg(app.pid, signal.SIGTERM)
        try:
            app.wait(timeout=10)
        except subprocess.TimeoutExpired:
            os.killpg(app.pid, signal.SIGKILL)
    for item in events():
        pid = item.get('pid')
        if not isinstance(pid, int):
            continue
        try:
            if str(cli).encode() in Path(f'/proc/{pid}/cmdline').read_bytes():
                os.kill(pid, signal.SIGKILL)
        except (FileNotFoundError, ProcessLookupError, PermissionError):
            pass
    for name in ('state.json', 'state.previous.json'):
        path = root / 'runtime' / name
        if path.exists():
            shutil.copyfile(path, evidence / name)
    native = root / 'runtime' / 'native-v1'
    for index, path in enumerate(native.rglob('*.jsonl') if native.exists() else []):
        shutil.copyfile(path, evidence / f'native-transcript-{index}.jsonl')
    shutil.rmtree(project)
    log.close()
