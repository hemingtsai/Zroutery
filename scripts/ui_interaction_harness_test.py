"""Offline harness contracts; never starts Chromium or an HTTP server."""
from __future__ import annotations

import ast
import contextlib
import io
import json
from pathlib import Path
import re
import socket
import subprocess
import sys
import unittest
from unittest.mock import Mock, patch

import ui_interaction_test as harness
from ui_interaction import activity, config_models, driver as interaction_driver, takeover


def run_bridge(probe):
    """Exercise the injected bridge with a fresh JS realm per document, one tab buffer."""
    source = harness.HARNESS.split('<script>', 1)[1].split('</script>', 1)[0]
    script = """
        const vm = require('node:vm');
        const storage = new Map();
        const sessionStorage = {
            getItem: key => storage.get(key) ?? null,
            setItem: (key, value) => storage.set(key, value),
        };
        function load() {
            const page = { location: {search: ''}, addEventListener() {}, URLSearchParams,
                localStorage: { setItem() {} }, sessionStorage, setTimeout,
                __SAVE_DELAY__: 0, __GATEWAY_EVENT__: 'fixture', __CONFIG__: {models: []},
                __SERVER__: {}, __KEYS__: {} };
            page.window = page;
            vm.runInNewContext(%s, page);
            return page;
        }
        (async () => { %s })().then(value => console.log(JSON.stringify(value)));
    """ % (json.dumps(source), probe)
    completed = subprocess.run(['node', '-'], input=script, capture_output=True,
                               encoding='utf-8', timeout=10, check=True)
    return json.loads(completed.stdout)


class FixtureContracts(unittest.TestCase):
    def test_ui16_has_an_empty_installed_plugin_list(self):
        self.assertEqual(run_bridge("return load().__TAURI_INTERNALS__.invoke('list_plugins');"), [])

    def test_modeled_commands_do_not_log_raw_arguments_or_hide_extra_fields(self):
        result = run_bridge("""
            const page = load();
            page.__zrBeginCase('first', true);
            const invoke = page.__TAURI_INTERNALS__.invoke;
            const marker = 'argument-marker';
            await invoke('get_logs', {extra: marker});
            await invoke('copy_text', {text: marker});
            await invoke('set_provider_key', {providerId: 'anthropic', apiKey: marker});
            await invoke('save_config', {config: {models: [], extra: marker}});
            await invoke('api_checkin', {providerId: 'deepseek', accountId: 'main', [marker]: marker});
            await invoke('client_setup_apply', {agent: 'codex', options: {
                default_class: 'fixture-exact-model', standby: true, [marker]: marker,
            }, expectedFingerprint: 'preview-codex-standby'});
            return {log: page.__zrStub.log(), buffer: [...storage.values()]};
        """)
        self.assertNotIn('argument-marker', json.dumps(result))
        log = {entry['cmd']: entry for entry in result['log']}
        for cmd in ('get_logs', 'copy_text', 'save_config'):
            self.assertEqual(log[cmd], {'cmd': cmd})
        self.assertNotEqual(log['set_provider_key']['args']['apiKey'], 'DUMMY_PROVIDER_B_ONLY')
        self.assertNotEqual(log['api_checkin']['args'], {'providerId': 'deepseek', 'accountId': 'main'})
        self.assertNotEqual(log['client_setup_apply']['args']['options'],
                            {'default_class': 'fixture-exact-model', 'standby': True})

    def test_import_log_distinguishes_previews_and_omits_raw_paths_and_bindings(self):
        result = run_bridge("""
            const page = load();
            const invoke = page.__TAURI_INTERNALS__.invoke;
            const first = await invoke('preview_usage_history_import', {path: 'argument-marker', runId: 'first-marker'});
            const other = await invoke('preview_usage_history_import', {path: 'other-marker', runId: 'second-marker'});
            await invoke('commit_usage_history_import', {runId: first.run_id, fingerprint: other.fingerprint}).catch(() => {});
            await invoke('commit_usage_history_import', {runId: first.run_id, fingerprint: first.fingerprint, path: 'path-marker'});
            return page.__zrStub.log();
        """)
        self.assertNotIn('-marker', json.dumps(result))
        first, second, rejected, committed = result
        self.assertTrue(rejected['rejected'])
        self.assertNotIn('args', rejected)
        self.assertNotEqual(first['args']['runId'], second['args']['runId'])
        self.assertEqual(committed['args']['runId'], first['args']['runId'])
        self.assertIn('path', committed['args'])

    def test_standby_failures_agree_across_projections(self):
        summary = run_bridge("return (await load().__TAURI_INTERNALS__.invoke('get_usage_sources')).standby.summary;")
        self.assertEqual((summary['requests'], summary['failures']), (2, 1))
        for projection in ('per_model', 'per_client'):
            for field in ('requests', 'failures', 'input_tokens', 'output_tokens'):
                self.assertEqual(summary[field], sum(row[field] for row in summary[projection]))
        self.assertEqual(summary['per_client'][1]['failures'], 1, 'retain the failed-client fixture')

    def test_unknown_command_default_rejects_and_records(self):
        result = run_bridge("""
            const page = load();
            const errors = [];
            for (const cmd of ['unmodeled_probe', 'arbitrary-name', 'trip_model_health']) {
                try { await page.__TAURI_INTERNALS__.invoke(cmd, {extra: 'argument-marker'}); }
                catch (error) { errors.push(error.message); }
            }
            const log = page.__zrStub.log();
            const rejected = page.__zrStub.state.rejectedCommands;
            page.__zrStub.reset();
            page.__zrBeginCase('first', true);
            const next = load();
            const evidence = next.__zrUnmodeledCommands('first');
            const buffer = [...storage.values()];
            next.__zrBeginCase('second');
            return {errors, log, rejected, evidence, buffer, clean: next.__zrUnmodeledCommands('second')};
        """)
        self.assertEqual(len(result['errors']), 3)
        self.assertEqual(result['evidence'], ['unmodeled_probe', '<unknown>', 'trip_model_health'])
        self.assertEqual(result['rejected'], result['evidence'])
        self.assertEqual([entry['cmd'] for entry in result['log']], result['evidence'])
        self.assertTrue(all(entry['rejected'] and entry['unmodeled'] and 'args' not in entry for entry in result['log']))
        self.assertNotIn('arbitrary-name', json.dumps(result))
        self.assertNotIn('argument-marker', json.dumps(result))
        self.assertEqual(result['clean'], [])

    def test_delayed_promises_follow_startup_but_cannot_cross_case_boundary(self):
        result = run_bridge("""
            const page = load();
            page.__zrStub.setDelay('unmodeled_probe', 1);
            const delayed = () => page.__TAURI_INTERNALS__.invoke('unmodeled_probe').catch(() => {});
            const startup = delayed();
            page.__zrBeginCase('first', true);
            await startup;
            const first = page.__zrUnmodeledCommands('first');
            const previous = delayed();
            page.__zrBeginCase('second');
            await previous;
            return [first, page.__zrUnmodeledCommands('second'), page.__zrStub.state.unmodeledCommands];
        """)
        self.assertEqual(result, [['unmodeled_probe'], [], []])

    def test_storage_fault_and_local_backlog_survive_a_later_successful_collection(self):
        result = run_bridge("""
            const page = load();
            page.__zrBeginCase('first', true);
            const original = sessionStorage.setItem;
            sessionStorage.setItem = () => { throw new Error('arbitrary-text'); };
            try { await page.__TAURI_INTERNALS__.invoke('unmodeled_probe'); } catch {}
            sessionStorage.setItem = original;
            const local = page.__zrUnmodeledCommands('first');
            const after = load().__zrUnmodeledCommands('first');
            return [local, after];
        """)
        self.assertEqual(result, [['unmodeled_probe', 'interaction audit storage failure']] * 2)


class DriverContracts(unittest.TestCase):
    def test_tab_dispatches_native_input_without_scripted_focus(self):
        driver = object.__new__(harness.DevTools)
        driver.call = Mock(return_value={})
        driver.click_selector = Mock()
        driver.evaluate = Mock(return_value=True)
        self.assertEqual(activity.chart_keyboard_entry(driver), [])
        self.assertFalse(any('__zrTab(' in call.args[0] for call in driver.evaluate.call_args_list))
        calls = driver.call.call_args_list
        self.assertEqual([call.args[0] for call in calls], ['Input.dispatchKeyEvent'] * 2)
        self.assertEqual([call.args[1]['type'] for call in calls], ['keyDown', 'keyUp'])
        self.assertTrue(all(call.args[1]['key'] == 'Tab' and call.args[1]['windowsVirtualKeyCode'] == 9
                            and call.args[1]['modifiers'] == 0 for call in calls))

    def test_unmodeled_commands_become_case_failures(self):
        driver = Mock()
        driver.evaluate.return_value = ['unmodeled_probe', 'missing_application_command', 'arbitrary-name']
        failures = harness.unmodeled_failures(driver)
        self.assertEqual(failures, ['unmodeled interaction IPC command: unmodeled_probe',
                                    'unmodeled interaction IPC command: <unknown>'])

    def test_missing_audit_data_never_looks_like_an_empty_command_list(self):
        for reply in (None, {}, [None], 'not a list'):
            with self.subTest(reply=reply):
                devtools = Mock()
                devtools.evaluate.return_value = reply
                self.assertEqual(harness.unmodeled_failures(devtools), ['the command-contract audit was unavailable'])


class DomainContracts(unittest.TestCase):
    def test_original_prefix_and_single_registry(self):
        actual = [int(re.match(r'UI-(\d+)', spec['label'])[1]) for spec in harness.CASES]
        existing = [number for number in actual if number not in (36, 37, 38)]
        self.assertEqual(existing, [32, 1, 2, 3, 4, 5, 6, 27, 28, 29, 30, 7, 8, 9, 10, 11,
                                    12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 35, 42, 31, 39, 40, 41, 33, 34, 43])
        self.assertEqual(actual[-3:], [36, 37, 38])
        self.assertIs(harness.CASES[actual.index(19)]['run'], config_models.case_ui19_a_decision_provider_offers_its_own_settings)
        self.assertIs(harness.CASES[actual.index(35)]['run'], takeover.case_ui35_takeover_release_uses_current_strategy)
        self.assertEqual(len(actual), len(set(actual)))
        self.assertEqual(len({spec['run'] for spec in harness.CASES}), len(actual))
        roots = [Path(__file__).with_name('ui_interaction_test.py'),
                 *Path(__file__).with_name('ui_interaction').glob('*.py')]
        registries = [(path.name, node.lineno) for path in roots
                      for node in ast.parse(path.read_text(encoding='utf-8')).body
                      if isinstance(node, ast.Assign) and any(isinstance(target, ast.Name) and target.id == 'CASES' for target in node.targets)]
        self.assertEqual([name for name, _line in registries], ['ui_interaction_test.py'])

    def test_domain_modules_do_not_import_entry_or_each_other(self):
        package = Path(__file__).with_name('ui_interaction')
        domains = {'activity', 'config_models', 'providers_accounts', 'shell', 'takeover', 'learning', 'page_feedback'}
        for name in domains:
            for node in ast.walk(ast.parse((package / (name + '.py')).read_text(encoding='utf-8'))):
                if isinstance(node, ast.ImportFrom):
                    self.assertNotEqual(node.module, 'ui_interaction_test')
                    self.assertNotIn(node.module, domains, 'behavior domains must not depend on sibling cases')


class SelectionContracts(unittest.TestCase):
    def test_bare_only_is_unrun_before_any_resource_lookup(self):
        for argv in (['--only'], ['--only', 'UI-35'], ['--only='], ['--only=  '], ['--onyl=UI-35'],
                     ['--only=UI-19', '--only=UI-35']):
            with self.subTest(argv=argv):
                output = io.StringIO()
                with patch.object(sys, 'argv', ['ui_interaction_test.py', *argv]), \
                     patch.object(harness.os.path, 'exists', side_effect=AssertionError('build lookup')), \
                     patch.object(harness, 'find_chromium', side_effect=AssertionError('browser lookup')), \
                     contextlib.redirect_stdout(output):
                    self.assertEqual(harness.main(), 2)
                self.assertIn('UNRUN interaction selection', output.getvalue())
                self.assertIn('--only=', output.getvalue())

    def test_zero_match_is_unrun_before_build_or_browser(self):
        output = io.StringIO()
        with patch.object(sys, 'argv', ['ui_interaction_test.py', '--only=NO-SUCH-CASE']), \
             patch.object(harness, 'find_chromium', side_effect=AssertionError('browser lookup')), \
             contextlib.redirect_stdout(output):
            status = harness.main()
        self.assertEqual(status, 2)
        self.assertIn('UNRUN', output.getvalue())
        self.assertIn('no cases', output.getvalue())

    def test_original_order_preserved_when_filtering(self):
        ui34 = next(spec for spec in harness.CASES if spec['label'].startswith('UI-34'))
        self.assertEqual(harness.select_cases(harness.CASES, ['--only=UI-34']), [ui34])
        self.assertEqual(harness.select_cases(harness.CASES, []), list(harness.CASES))
        with self.assertRaises(ValueError):
            harness.select_cases(harness.CASES, ['--only='])
        with self.assertRaises(ValueError):
            harness.select_cases(harness.CASES, ['--only=UI-1', '--only=UI-2'])


class ChartCandidateContracts(unittest.TestCase):
    def test_date_return_waits_for_the_restored_report(self):
        driver = Mock()
        driver.evaluate.return_value = True
        with patch('ui_interaction.activity.chart_keyboard_entry', return_value=[]), \
             patch('ui_interaction.activity.open_page'):
            self.assertEqual(harness.case_ui36_chart_date_returns(driver), [])
        waits = [call.args[0] for call in driver.wait_for.call_args_list]
        self.assertTrue(any("rect[data-level]').length === 3" in expression for expression in waits))
        self.assertTrue(any('restored date is explicitly navigable' == call.args[1] for call in driver.wait_for.call_args_list))

    def test_range_cycle_has_focused_normalization_and_real_controls(self):
        driver = Mock()
        driver.evaluate.side_effect = lambda expression: False if expression == "document.querySelector('.chart-card') !== null" else True
        with patch('ui_interaction.activity.chart_keyboard_entry', return_value=[]), \
             patch('ui_interaction.activity.open_page'):
            self.assertEqual(harness.case_ui37_chart_range_cycle(driver), [])
        clicks = [call.args for call in driver.click_selector.call_args_list]
        self.assertIn(('.chart-toolbar [role=radio]', 1), clicks)
        self.assertIn(('.chart-toolbar [role=radio]', 2), clicks)
        self.assertEqual(clicks.count(('.chart-toolbar [role=radio]', 5)), 2)
        self.assertEqual(clicks.count(('.chart-toolbar [role=radio]', 6)), 4)
        evaluations = [call.args[0] for call in driver.evaluate.call_args_list]
        self.assertEqual(evaluations.count("document.querySelectorAll('.chart-toolbar [role=radio]')[5].click()"), 2)
        self.assertEqual(evaluations.count("document.querySelectorAll('.chart-toolbar [role=radio]')[6].click()"), 2)

    def test_quiet_cycle_restores_requests_after_zero_tokens(self):
        driver = Mock()
        driver.evaluate.return_value = False
        with patch('ui_interaction.activity.chart_keyboard_entry', return_value=[]), \
             patch('ui_interaction.activity.open_page'):
            self.assertEqual(harness.case_ui38_chart_quiet_recovery(driver), [])
        self.assertEqual([call.args for call in driver.click_selector.call_args_list],
                         [('.chart-toolbar [role=radio]', 4), ('.chart-toolbar [role=radio]', 3)])


class LifecycleContracts(unittest.TestCase):
    def test_failed_kill_still_waits_and_does_not_print_the_command_line(self):
        process = Mock()
        process.poll.return_value = None
        process.kill.side_effect = OSError('stop failed')
        process.wait.side_effect = subprocess.TimeoutExpired(['browser', 'fixture-url'], 10)
        with self.assertRaises(harness.LifecycleIncomplete) as raised:
            harness.stop_browser(process)
        process.wait.assert_called_once_with(timeout=10)
        self.assertIn('stop: OSError', str(raised.exception))
        self.assertIn('wait: TimeoutExpired', str(raised.exception))
        self.assertNotIn('fixture-url', str(raised.exception))

    def test_browser_wait_must_confirm_termination(self):
        process = Mock()
        process.wait.return_value = None
        with self.assertRaisesRegex(harness.LifecycleIncomplete, 'no exit status'):
            harness.stop_browser(process)

    def test_devtools_close_checks_reader_and_socket(self):
        for closed, fileno in ((False, -1), (True, 1)):
            devtools = object.__new__(harness.DevTools)
            devtools.ws = Mock()
            devtools.ws.reader.closed = closed
            devtools.ws.sock.fileno.return_value = fileno
            with self.subTest(closed=closed, fileno=fileno), self.assertRaises(harness.LifecycleIncomplete):
                devtools.close()

    def test_timeout_is_lifecycle_incomplete(self):
        process = Mock()
        process.poll.return_value = None
        process.wait.side_effect = subprocess.TimeoutExpired('owned-browser', 10)
        with self.assertRaisesRegex(harness.LifecycleIncomplete, 'lifecycle incomplete'):
            harness.stop_browser(process)
        process.kill.assert_called_once()

    def test_reaped_browser_is_complete(self):
        process = Mock()
        process.poll.return_value = None
        process.wait.return_value = -9
        harness.stop_browser(process)
        process.kill.assert_called_once()
        process.wait.assert_called_once_with(timeout=10)

    def test_already_exited_browser_is_still_reaped(self):
        process = Mock()
        process.poll.return_value = 0
        process.wait.return_value = 0
        harness.stop_browser(process)
        process.kill.assert_not_called()
        process.wait.assert_called_once_with(timeout=10)


class RunnerContracts(unittest.TestCase):
    def run_fake(self, *, unsupported=(), timeout_on_restart=False, timeout_on_finish=False,
                 launch_failure=False, connect_failure=False, interrupted_case=False, cleanup_failure=False):
        driver = Mock()
        driver.evaluate.return_value = list(unsupported)
        processes = []

        def launch(*_args):
            if launch_failure:
                raise OSError('fixture launch refused')
            process = Mock()
            process.poll.return_value = None
            process.wait.return_value = -9
            if timeout_on_restart or timeout_on_finish:
                process.wait.side_effect = subprocess.TimeoutExpired('owned-browser', 10)
            processes.append(process)
            return process

        server = Mock()
        if cleanup_failure:
            driver.close.side_effect = OSError('client still open')
            server.shutdown.side_effect = OSError('shutdown failed')
            server.server_close.side_effect = OSError('server still open')
        case = {'label': 'UI-999 fake case', 'run': lambda _driver: []}
        if interrupted_case:
            case['run'] = Mock(side_effect=[harness.ProtocolError('fixture CDP read timed out'), []])
        if timeout_on_restart:
            case['query'] = {'fixture': True}
        output = io.StringIO()
        with contextlib.ExitStack() as stack:
            connect = Mock(side_effect=harness.ProtocolError('the browser exposed no DevTools page target')) if connect_failure else Mock(return_value=driver)
            for name, replacement in (
                ('CASES', (case,)), ('stage_page', Mock()), ('serve', Mock(return_value=(server, 8780))),
                ('free_port', Mock(return_value=9220)), ('launch', launch),
                ('connect', connect), ('reload', Mock()),
                ('find_chromium', Mock(return_value='owned-browser')),
            ):
                stack.enter_context(patch.object(harness, name, replacement))
            stack.enter_context(patch.object(sys, 'argv', ['ui_interaction_test.py']))
            stack.enter_context(patch.object(harness.os.path, 'exists', return_value=True))
            stack.enter_context(patch.object(harness.tempfile, 'mkdtemp', side_effect=['fixture-stage', 'fixture-profile']))
            cleanup = stack.enter_context(patch.object(harness.shutil, 'rmtree'))
            if cleanup_failure:
                cleanup.side_effect = [OSError('profile still locked'), OSError('stage still locked')]
            stack.enter_context(contextlib.redirect_stdout(output))
            status = harness.main()
        return status, output.getvalue(), server, processes, cleanup

    def test_unsupported_ipc_cannot_be_a_complete_pass(self):
        status, output, server, processes, _cleanup = self.run_fake(unsupported=['unmodeled_probe'])
        self.assertEqual(status, 1)
        self.assertIn('unmodeled interaction IPC command: unmodeled_probe', output)
        self.assertNotIn('PASS UI-999', output)
        server.server_close.assert_called_once()
        processes[0].wait.assert_called_once()

    def test_restart_timeout_stops_before_a_second_launch(self):
        status, output, _server, processes, cleanup = self.run_fake(timeout_on_restart=True)
        self.assertEqual(status, 2)
        self.assertIn('lifecycle incomplete', output)
        self.assertIn('completed 0 of 1', output)
        self.assertEqual(len(processes), 1)
        self.assertNotIn('PASS UI-999', output)
        cleanup.assert_not_called()

    def test_launch_failure_still_closes_owned_server(self):
        status, output, server, _processes, cleanup = self.run_fake(launch_failure=True)
        self.assertNotEqual(status, 0)
        self.assertIn('fixture launch refused', output)
        server.shutdown.assert_called_once()
        server.server_close.assert_called_once()
        self.assertEqual(cleanup.call_count, 2)

    def test_startup_connect_timeout_is_unrun_and_exit_two(self):
        status, output, server, processes, _cleanup = self.run_fake(connect_failure=True)
        self.assertEqual(status, 2)
        self.assertIn('UNRUN: the interaction test could not run: the browser exposed no DevTools page target', output)
        self.assertNotIn('PASS UI-999', output)
        self.assertEqual(len(processes), 1)
        server.shutdown.assert_called_once()
        server.server_close.assert_called_once()

    def test_cleanup_failures_accumulate_and_still_reap_the_owned_process(self):
        status, output, server, processes, cleanup = self.run_fake(cleanup_failure=True)
        self.assertEqual(status, 2)
        for reason in ('client still open', 'shutdown failed', 'server still open', 'profile still locked', 'stage still locked'):
            self.assertIn(reason, output)
        processes[0].wait.assert_called_once_with(timeout=10)
        server.server_close.assert_called_once()
        self.assertEqual(cleanup.call_count, 2)

    def test_final_teardown_timeout_is_not_complete_success(self):
        status, output, server, processes, cleanup = self.run_fake(timeout_on_finish=True)
        self.assertEqual(status, 2)
        self.assertIn('PASS UI-999', output, 'the completed assertion result remains visible')
        self.assertIn('UNRUN interaction completion', output)
        self.assertEqual(len(processes), 1)
        server.shutdown.assert_called_once()
        cleanup.assert_not_called()

    def test_recovered_cdp_timeout_cannot_be_a_complete_pass(self):
        status, output, _server, processes, _cleanup = self.run_fake(interrupted_case=True)
        self.assertEqual(status, 2)
        self.assertEqual(len(processes), 2)
        self.assertIn('attempt 1 incomplete: fixture CDP read timed out', output)
        self.assertNotIn('PASS UI-999', output)


class ReadinessDriver:
    """Only the transport/DOM answers are fake; reload and seed stay real."""

    def __init__(self, error=None):
        self.error = error
        self.reads = 0
        self.calls = []
        self.evaluations = []
        self.waits = []

    def call(self, method, params=None):
        self.calls.append((method, params))
        return {}

    def evaluate(self, expression):
        self.evaluations.append(expression)
        if expression.startswith('window.__zrBeginCase('):
            return None
        if expression == interaction_driver.RELOAD_DOCUMENT:
            return None
        if expression.startswith('document.readyState'):
            self.reads += 1
            if self.error is not None:
                error, self.error = self.error, None
                raise error
            return True
        if expression.startswith('/['):
            return False
        if expression.startswith('Number(document.documentElement.dataset.zrRefreshes'):
            return 0
        if expression.startswith('window.__zrReload('):
            return True
        if expression == 'window.__zrStub.state.unmodeledCommands' or expression.startswith('window.__zrUnmodeledCommands('):
            return []
        raise AssertionError('unexpected evaluation: ' + expression)

    def wait_for(self, *args, **kwargs):
        self.waits.append((args, kwargs))

    def close(self):
        pass


class DocumentAuditDriver(ReadinessDriver):
    """Model document destruction separately from tab-scoped session storage."""

    def __init__(self, inject=True):
        super().__init__()
        self.url = 'http://offline.invalid/?recent=[]'
        self.mode = 'geek'
        self.audit = []
        self.persisted = {'caseId': None, 'commands': []}
        self.document_case = None
        self.events = []
        self.inject = inject

    def replace_document(self):
        self.events.append(('document_replaced', list(self.audit)))
        self.audit = []
        self.document_case = self.persisted['caseId']

    def call(self, method, params=None):
        if method == 'Page.navigate':
            self.url = params['url']
            self.mode = harness.urllib.parse.parse_qs(harness.urllib.parse.urlsplit(self.url).query).get('mode', ['geek'])[0]
            self.replace_document()
        return super().call(method, params)

    def evaluate(self, expression):
        if expression.startswith('window.__zrBeginCase('):
            case_id, retain_document = harness.json.loads('[' + expression[len('window.__zrBeginCase('):-1] + ']')
            commands = self.persisted['commands'] if self.persisted['caseId'] in (None, case_id) else []
            if retain_document:
                commands = [*commands, *self.audit]
            self.persisted = {'caseId': case_id, 'commands': list(commands)}
            self.document_case = case_id
            self.audit = []
            self.events.append(('case_boundary', case_id))
            return None
        if expression.startswith('window.__zrUnmodeledCommands('):
            expected = expression[len('window.__zrUnmodeledCommands('):-1]
            if expected and harness.json.loads(expected) != self.persisted['caseId']:
                raise harness.ProtocolError('interaction command audit boundary changed')
            self.events.append(('persistent_audit', list(self.persisted['commands'])))
            return list(self.persisted['commands'])
        if expression == 'window.__zrStub.state.unmodeledCommands':
            return list(self.audit)
        if expression == 'location.href':
            return self.url
        if expression == interaction_driver.RELOAD_DOCUMENT:
            self.replace_document()
            return None
        if expression == "document.querySelectorAll('.page .list-row').length":
            return int(self.mode == 'simple')
        if '.timeline-outcome .dot-label' in expression:
            return [dict(text=text, hidden=False, width=30, height=15) for text in ('Succeeded', 'Failed')]
        if expression == "window.__zrStub.log('save_config').length":
            return 0
        if expression == "document.querySelectorAll('.timeline-time time[datetime]').length":
            return 2
        if expression.startswith('history.replaceState'):
            return None
        return super().evaluate(expression)

    def click_selector(self, selector, index=0):
        if self.inject and selector == '.section:last-child .section-head button.linky':
            command = 'unmodeled_probe'
            self.audit.append(command)
            if self.document_case == self.persisted['caseId']:
                self.persisted['commands'].append(command)
            self.events.append(('caught_unknown', command))


class RecoveryContracts(unittest.TestCase):
    def run_actual(self, cases, drivers):
        processes = []
        def launch(*_args):
            process = Mock()
            process.poll.return_value = None
            process.wait.return_value = -9
            processes.append(process)
            return process
        server = Mock()
        output = io.StringIO()
        with contextlib.ExitStack() as stack:
            for name, value in (
                ('CASES', tuple(cases)), ('stage_page', Mock()), ('serve', Mock(return_value=(server, 8780))),
                ('free_port', Mock(return_value=9220)), ('launch', launch),
                ('connect', Mock(side_effect=drivers)), ('find_chromium', Mock(return_value='offline-only')),
            ):
                stack.enter_context(patch.object(harness, name, value))
            stack.enter_context(patch.object(sys, 'argv', ['ui_interaction_test.py']))
            stack.enter_context(patch.object(harness.os.path, 'exists', return_value=True))
            stack.enter_context(patch.object(harness.tempfile, 'mkdtemp', side_effect=['offline-stage', 'offline-profile']))
            stack.enter_context(patch.object(harness.shutil, 'rmtree'))
            stack.enter_context(patch.object(interaction_driver.time, 'sleep'))
            stack.enter_context(contextlib.redirect_stdout(output))
            status = harness.main()
        server.shutdown.assert_called_once()
        server.server_close.assert_called_once()
        return status, output.getvalue(), processes

    def test_first_timeout_survives_a_failed_reconnect(self):
        first = ReadinessDriver(socket.timeout('initial timeout'))
        status, output, processes = self.run_actual(
            [{'label': 'UI-999 retry', 'run': lambda _driver: []}], [first, OSError('cannot reconnect')])
        self.assertEqual(status, 2)
        self.assertIn('UNRUN: UI-999 retry', output)
        self.assertIn('initial timeout', output)
        self.assertIn('cannot reconnect', output)
        self.assertNotIn('PASS UI-999', output)
        for process in processes:
            process.wait.assert_called_once_with(timeout=10)

    def test_query_target_connect_timeout_is_unrun(self):
        for error in (TimeoutError('connection timeout'), harness.ProtocolError('the browser exposed no DevTools page target'),
                      harness.urllib.error.URLError(socket.timeout('target timeout'))):
            with self.subTest(error=error):
                status, output, processes = self.run_actual([
                    {'label': 'UI-999 query case', 'query': {'recent': []}, 'run': lambda _driver: []},
                ], [ReadinessDriver(), error])
                self.assertEqual(status, 2)
                self.assertIn('UNRUN: the interaction test could not run', output)
                self.assertNotIn('PASS UI-999', output)
                self.assertEqual(len(processes), 2)
                for process in processes:
                    process.wait.assert_called_once_with(timeout=10)

    def test_non_timeout_protocol_or_transport_error_stays_failed_after_recovery(self):
        for error in (OSError('transport closed'), ValueError('invalid reply'),
                      harness.ProtocolError('the page raised: the simulated operation timed out')):
            with self.subTest(error=error):
                status, output, processes = self.run_actual([
                    {'label': 'UI-999 failed', 'run': lambda _driver: []},
                ], [ReadinessDriver(error), ReadinessDriver()])
                self.assertEqual(status, 1)
                self.assertEqual(len(processes), 2)
                self.assertIn('FAIL UI-999', output)
                self.assertNotIn('PASS UI-999', output)

    def test_caught_seed_timeout_cannot_be_a_pass(self):
        def catch_timeout(devtools):
            devtools.error = harness.ProtocolError('no reply to Runtime.evaluate within 30s')
            with self.assertRaises(harness.ProtocolError):
                interaction_driver.seed(devtools)
            return []

        status, output, _ = self.run_actual([
            {'label': 'UI-999 caught seed', 'run': catch_timeout},
        ], [ReadinessDriver()])
        self.assertEqual(status, 2)
        self.assertIn('UNRUN: UI-999 caught seed', output)
        self.assertIn('attempt 1 incomplete in seed: no reply', output)
        self.assertNotIn('PASS UI-999', output)

    def test_actual_reload_timeout_retry_remains_incomplete(self):
        first = ReadinessDriver(socket.timeout('actual reload socket timeout'))
        recovered = ReadinessDriver()
        status, output, processes = self.run_actual(
            [{'label': 'UI-999 actual reload', 'run': lambda _driver: []}], [first, recovered])
        self.assertEqual(status, 2)
        self.assertEqual(len(processes), 2)
        self.assertGreater(recovered.reads, 0, 'the diagnostic retry must actually recover')
        self.assertIn('attempt 1 incomplete: actual reload socket timeout', output)
        self.assertNotIn('PASS UI-999', output)

    def test_actual_seed_timeout_retry_remains_incomplete(self):
        first, recovered = ReadinessDriver(), ReadinessDriver()
        def seed_case(devtools):
            if devtools is first:
                devtools.error = socket.timeout('actual seed socket timeout')
            interaction_driver.seed(devtools, config={})
            return []
        status, output, processes = self.run_actual(
            [{'label': 'UI-999 actual seed', 'run': seed_case}], [first, recovered])
        self.assertEqual(status, 2)
        self.assertEqual(len(processes), 2)
        self.assertTrue(any(expr.startswith('window.__zrReload(') for expr in recovered.evaluations))
        self.assertIn('attempt 1 incomplete: actual seed socket timeout', output)
        self.assertNotIn('PASS UI-999', output)

    def test_each_actual_helper_timeout_survives_multiple_retries(self):
        status, output, processes = self.run_actual(
            [{'label': 'UI-999 multiple timeouts', 'run': lambda _driver: []}],
            [ReadinessDriver(socket.timeout('first actual timeout')),
             ReadinessDriver(socket.timeout('second actual timeout')), ReadinessDriver()])
        self.assertEqual(status, 2)
        self.assertEqual(len(processes), 3)
        self.assertIn('attempt 1 incomplete: first actual timeout', output)
        self.assertIn('attempt 2 incomplete: second actual timeout', output)
        self.assertNotIn('PASS UI-999', output)

    def test_actual_reload_readiness_deadline_cannot_start_a_clean_load(self):
        devtools = ReadinessDriver()
        with patch.object(interaction_driver.time, 'monotonic', side_effect=[0.0, 26.0]), \
             self.assertRaisesRegex(harness.ProtocolError, 'readiness timed out'):
            interaction_driver.reload(devtools)
        self.assertEqual(devtools.evaluations.count(interaction_driver.RELOAD_DOCUMENT), 1)

    def test_successful_reply_after_the_readiness_deadline_cannot_pass(self):
        for helper in (interaction_driver.reload, interaction_driver.seed):
            with self.subTest(helper=helper.__name__), \
                 patch.object(interaction_driver.time, 'monotonic', side_effect=[0.0, 1.0, 26.0]), \
                 self.assertRaises(harness.ProtocolError) as raised:
                helper(ReadinessDriver())
            self.assertTrue(harness.timed_out(raised.exception))

    def test_errors_with_equal_messages_cannot_hide_a_caught_timeout(self):
        def two_errors(devtools):
            for error in (TimeoutError('same message'), OSError('same message')):
                devtools.error = error
                with self.assertRaises(type(error)):
                    interaction_driver.seed(devtools)
            return []

        status, output, _ = self.run_actual([
            {'label': 'UI-999 duplicate diagnostics', 'run': two_errors},
        ], [ReadinessDriver()])
        self.assertEqual(status, 2)
        self.assertIn('UNRUN: UI-999', output)
        self.assertEqual(output.count('same message'), 2)

    def test_reload_readiness_deadline_survives_a_case_catching_it(self):
        def catch_timeout(devtools):
            with patch.object(interaction_driver.time, 'monotonic', side_effect=[0.0, 26.0]), \
                 self.assertRaises(harness.ProtocolError):
                interaction_driver.reload(devtools)
            return []

        status, output, _ = self.run_actual([
            {'label': 'UI-999 caught reload', 'run': catch_timeout},
        ], [ReadinessDriver()])
        self.assertEqual(status, 2)
        self.assertIn('UNRUN: UI-999 caught reload', output)
        self.assertIn('readiness timed out after a reload', output)
        self.assertNotIn('PASS UI-999', output)

    def test_unknown_and_assertions_survive_a_protocol_retry_together(self):
        first, recovered = DocumentAuditDriver(), DocumentAuditDriver(inject=False)
        def interrupted_case(devtools):
            if devtools is first:
                devtools.click_selector('.section:last-child .section-head button.linky')
                raise socket.timeout('actual case transport deadline')
            return ['retained product assertion']
        status, output, _processes = self.run_actual(
            [{'label': 'UI-999 aggregate failures', 'run': interrupted_case}], [first, recovered])
        self.assertEqual(status, 2)
        self.assertIn('unmodeled_probe', output)
        self.assertIn('retained product assertion', output)
        self.assertIn('attempt 1 incomplete: actual case transport deadline', output)
        self.assertNotIn('PASS UI-999', output)

    def test_unrun_exit_code_is_not_lowered_by_later_product_failure(self):
        first, recovered = ReadinessDriver(socket.timeout('first case timeout')), ReadinessDriver()
        status, output, _processes = self.run_actual([
            {'label': 'UI-999 incomplete first case', 'run': lambda _driver: []},
            {'label': 'UI-998 product failure after unrun', 'run': lambda _driver: ['assertion failed']},
        ], [first, recovered])
        self.assertEqual(status, 2)
        self.assertIn('attempt 1 incomplete: first case timeout', output)
        self.assertIn('assertion failed', output)
        self.assertNotIn('PASS UI-999 incomplete first case', output)

    def test_finally_timeout_cannot_erase_the_first_actual_helper_timeout(self):
        class TwoTimeouts(ReadinessDriver):
            def __init__(self):
                super().__init__()
                self.seed_phase = False
            def evaluate(self, expression):
                if self.seed_phase and expression.startswith('document.readyState'):
                    raise socket.timeout('original seed timeout before finally')
                if self.seed_phase and expression == interaction_driver.RELOAD_DOCUMENT:
                    raise socket.timeout('cleanup reload timeout in finally')
                return super().evaluate(expression)
        first = TwoTimeouts()
        def seed_then_cleanup(devtools):
            if devtools is first:
                devtools.seed_phase = True
            try:
                interaction_driver.seed(devtools, config={})
            finally:
                interaction_driver.reload(devtools)
            return []
        status, output, _processes = self.run_actual(
            [{'label': 'UI-999 two actual helper timeouts', 'run': seed_then_cleanup}], [first, ReadinessDriver()])
        self.assertEqual(status, 2)
        self.assertIn('original seed timeout before finally', output)
        self.assertIn('cleanup reload timeout in finally', output)
        self.assertNotIn('PASS UI-999', output)

    def test_actual_readiness_only_retries_explicit_navigation_transients(self):
        transient = harness.ProtocolError("Runtime.evaluate: {'code': -32000, 'message': 'Execution context was destroyed.'}")
        for helper in (interaction_driver.reload, interaction_driver.seed):
            with self.subTest(helper=helper.__name__):
                devtools = ReadinessDriver(transient)
                with patch.object(interaction_driver.time, 'sleep'):
                    helper(devtools)
                self.assertEqual(devtools.reads, 2)
                for error in (socket.timeout('socket deadline'), harness.ProtocolError('no reply to Runtime.evaluate within 30s'),
                              harness.ProtocolError("Runtime.evaluate: {'code': -32001, 'message': 'Execution context was destroyed.'}"),
                              harness.ProtocolError("Page.navigate: {'code': -32000, 'message': 'Execution context was destroyed.'}"),
                              harness.ProtocolError('Runtime.evaluate: malformed'),
                              harness.ProtocolError('the page raised: Execution context was destroyed.'), OSError('transport closed')):
                    with self.subTest(error=str(error)), patch.object(interaction_driver.time, 'sleep'):
                        with self.assertRaises(type(error)):
                            helper(ReadinessDriver(error))

    def test_actual_begin_case_readiness_timeout_is_incomplete(self):
        class AuditReadinessTimeout(ReadinessDriver):
            def wait_for(self, *args, **kwargs):
                raise socket.timeout('actual begin-case readiness timeout')
        status, output, processes = self.run_actual(
            [{'label': 'UI-999 audit readiness', 'run': lambda _driver: []}],
            [AuditReadinessTimeout(), ReadinessDriver()])
        self.assertEqual(status, 2)
        self.assertEqual(len(processes), 2)
        self.assertIn('attempt 1 incomplete: actual begin-case readiness timeout', output)
        self.assertNotIn('PASS UI-999', output)

    def test_context_loss_dispatching_a_write_is_never_a_readiness_retry(self):
        for command, helper, args in (
            ('window.__zrReload(', interaction_driver.seed, ()),
            ('window.__zrBeginCase(', interaction_driver.begin_case, ('fixture',)),
        ):
            with self.subTest(command=command):
                devtools = ReadinessDriver()
                writes = []
                evaluate = devtools.evaluate

                def lose_first_reply(expression):
                    if expression.startswith(command):
                        writes.append(command)
                        if len(writes) == 1:
                            raise harness.ProtocolError("Runtime.evaluate: {'code': -32000, 'message': 'Execution context was destroyed.'}")
                    return evaluate(expression)

                devtools.evaluate = lose_first_reply
                with interaction_driver.attempt_audit() as observed, self.assertRaises(harness.ProtocolError):
                    helper(devtools, *args)
                self.assertEqual(writes, [command])
                self.assertEqual(len(observed), 1)

    def test_actual_cdp_call_caught_by_case_still_prevents_pass(self):
        devtools = object.__new__(harness.DevTools)
        devtools._next_id = 0
        devtools.ws = Mock()
        devtools.ws.recv_text.side_effect = socket.timeout('caught actual CDP socket timeout')
        def caught_case(_driver):
            try:
                devtools.call('Runtime.evaluate', {'expression': 'true'})
            except socket.timeout:
                pass
            return []
        status, output, _processes = self.run_actual(
            [{'label': 'UI-999 caught actual call', 'run': caught_case}], [ReadinessDriver()])
        self.assertEqual(status, 2)
        self.assertIn('incomplete in CDP call: caught actual CDP socket timeout', output)
        self.assertNotIn('PASS UI-999', output)

    def test_actual_command_audit_timeout_is_incomplete(self):
        class AuditReadTimeout(ReadinessDriver):
            def evaluate(self, expression):
                if expression.startswith('window.__zrUnmodeledCommands('):
                    raise socket.timeout('actual command-audit timeout')
                return super().evaluate(expression)
        status, output, _processes = self.run_actual(
            [{'label': 'UI-999 audit read', 'run': lambda _driver: []}], [AuditReadTimeout()])
        self.assertEqual(status, 2)
        self.assertIn('attempt 1 command-contract audit incomplete: actual command-audit timeout', output)
        self.assertNotIn('PASS UI-999', output)

    def test_actual_ui32_reload_keeps_unknown_and_next_case_is_clean(self):
        devtools = DocumentAuditDriver()
        status, output, _processes = self.run_actual([
            {'label': 'UI-32 actual original function', 'run': activity.case_ui32_overview_outcomes},
            {'label': 'UI-999 next clean case', 'run': lambda _driver: []},
        ], [devtools])
        self.assertEqual(status, 1)
        self.assertIn('FAIL UI-32', output)
        self.assertIn('unmodeled interaction IPC command: unmodeled_probe', output)
        self.assertIn('PASS UI-999 next clean case', output)
        self.assertIn(('document_replaced', ['unmodeled_probe']), devtools.events)
        self.assertEqual(devtools.persisted['commands'], [])

    def test_original_ui32_clean_path_still_passes(self):
        status, output, _processes = self.run_actual(
            [{'label': 'UI-32 clean actual function', 'run': activity.case_ui32_overview_outcomes}],
            [DocumentAuditDriver(inject=False)])
        self.assertEqual(status, 0)
        self.assertIn('PASS UI-32', output)


class AuditV2Contracts(unittest.TestCase):
    run_actual = RecoveryContracts.run_actual
    def actual_driver(self, responder):
        class WebSocket:
            def __init__(self):
                self.sock = Mock()
                self.reader = Mock(closed=False)
                self.request = None
            def send_text(self, text):
                self.request = harness.json.loads(text)
            def recv_text(self):
                reply = responder(self.request)
                return harness.json.dumps({'id': self.request['id'], **reply})
            def close(self):
                self.reader.closed = True
                self.sock.fileno.return_value = -1
        devtools = object.__new__(harness.DevTools)
        devtools._next_id = 0
        devtools.ws = WebSocket()
        return devtools

    def test_actual_evaluate_post_call_exception_caught_by_case(self):
        devtools = self.actual_driver(lambda _request: {'result': {'exceptionDetails': {'text': 'actual post-call evaluate FIRST'}}})
        def caught(_driver):
            try:
                devtools.evaluate('throw new Error("FIRST")')
            except harness.ProtocolError:
                pass
            return []
        status, output, _processes = self.run_actual(
            [{'label': 'UI-999 caught evaluate', 'run': caught}], [ReadinessDriver()])
        self.assertEqual(status, 1)
        self.assertIn('FAIL UI-999', output)
        self.assertIn('actual post-call evaluate FIRST', output)
        self.assertNotIn('PASS UI-999', output)

    def test_actual_context_loss_outside_readiness_is_not_exempt(self):
        devtools = self.actual_driver(lambda _request: {'error': {'code': -32000, 'message': 'Execution context was destroyed.'}})
        def caught(_driver):
            try:
                devtools.evaluate('ordinary case expression')
            except harness.ProtocolError:
                pass
            return []
        status, output, _processes = self.run_actual(
            [{'label': 'UI-999 context loss outside readiness', 'run': caught}], [ReadinessDriver()])
        self.assertEqual(status, 1)
        self.assertIn('FAIL UI-999', output)
        self.assertIn('Execution context was destroyed.', output)
        self.assertNotIn('PASS UI-999', output)

    def test_actual_context_loss_consumed_only_by_readiness_retry(self):
        for helper in (interaction_driver.reload, interaction_driver.seed):
            with self.subTest(helper=helper.__name__):
                pending = [True]
                def respond(request):
                    expression = request.get('params', {}).get('expression', '')
                    if expression.startswith('document.readyState') and pending:
                        pending.pop()
                        return {'error': {'code': -32000, 'message': 'Execution context was destroyed.'}}
                    value = True if expression.startswith(('document.readyState', 'Boolean(')) else False
                    return {'result': {'result': {'value': value}}}
                devtools = self.actual_driver(respond)
                with interaction_driver.attempt_audit() as observed, patch.object(interaction_driver.time, 'sleep'):
                    helper(devtools)
                self.assertEqual(observed, [])
                self.assertEqual(pending, [])

    def test_original_ui32_actual_evaluate_first_error_survives_finally(self):
        bad = [False]
        def respond(request):
            expression = request.get('params', {}).get('expression', '')
            if bad[0] and expression == interaction_driver.RELOAD_DOCUMENT:
                raise socket.timeout('SECOND actual cleanup timeout')
            if expression == "document.querySelectorAll('.page .list-row').length":
                bad[0] = True
                return {'result': {'exceptionDetails': {'text': 'FIRST actual UI32 evaluate failure'}}}
            if expression == 'location.href':
                value = 'http://offline.invalid/?recent=[]'
            elif expression.startswith('window.__zrUnmodeledCommands('):
                value = []
            elif expression.startswith(('Boolean(', 'document.readyState')):
                value = True
            else:
                value = False
            return {'result': {'result': {'value': value}}}
        devtools = self.actual_driver(respond)
        status, output, _processes = self.run_actual(
            [{'label': 'UI-32 actual evaluate/finally', 'run': activity.case_ui32_overview_outcomes}], [devtools] * 3)
        self.assertEqual(status, 2)
        self.assertIn('FIRST actual UI32 evaluate failure', output)
        self.assertIn('SECOND actual cleanup timeout', output)

    def test_initial_query_case_samples_bootstrap_before_replacement(self):
        class Startup(ReadinessDriver):
            def evaluate(self, expression):
                if expression.startswith('window.__zrUnmodeledCommands('):
                    self.evaluations.append(expression)
                    return ['unmodeled_probe']
                return super().evaluate(expression)
        initial = Startup()
        status, output, processes = self.run_actual(
            [{'label': 'UI-999 first query', 'query': {'recent': []}, 'run': lambda _driver: []}],
            [initial, ReadinessDriver()])
        self.assertEqual(status, 1)
        self.assertEqual(len(processes), 2)
        self.assertIn('unmodeled_probe', output)
        self.assertTrue(any(expression.startswith('window.__zrUnmodeledCommands(') for expression in initial.evaluations))


class AuditRecoveryContracts(unittest.TestCase):
    run_actual = RecoveryContracts.run_actual
    actual_driver = AuditV2Contracts.actual_driver

    def test_previous_unknown_does_not_contaminate_next_query_case(self):
        devtools = DocumentAuditDriver()
        status, output, _processes = self.run_actual([
            {'label': 'UI-32 original before query successor', 'run': activity.case_ui32_overview_outcomes},
            {'label': 'UI-999 clean query successor', 'query': {'recent': []}, 'run': lambda _driver: []},
        ], [devtools, devtools])
        self.assertEqual(status, 1)
        self.assertIn('FAIL UI-32', output)
        self.assertIn('unmodeled_probe', output)
        self.assertIn('PASS UI-999 clean query successor', output)

    def test_actual_navigation_collects_local_backlog_before_document_loss(self):
        backlog = ['unmodeled_probe', 'interaction audit storage failure']
        def respond(request):
            if request['method'] == 'Page.navigate':
                backlog.clear()
                return {'result': {}}
            return {'result': {'result': {'value': list(backlog)}}}
        devtools = self.actual_driver(respond)
        audit = interaction_driver.CommandAudit('offline-run:0')
        audit.bound = True
        with audit.scope():
            devtools.call('Page.navigate', {'url': 'http://offline.invalid/'})
        self.assertEqual(backlog, [])
        self.assertTrue(any('unmodeled_probe' in problem for problem in audit.failures))
        self.assertTrue(any('storage failure' in problem for problem in audit.failures))

    def test_actual_reload_keeps_failed_collection_incomplete_after_storage_recovers(self):
        denied = [True]
        def respond(request):
            expression = request.get('params', {}).get('expression', '')
            if expression.startswith('window.__zrUnmodeledCommands(') and denied:
                denied.pop()
                return {'result': {'exceptionDetails': {'text': 'storage denied at destruction boundary'}}}
            return {'result': {'result': {'value': []}}}
        devtools = self.actual_driver(respond)
        audit = interaction_driver.CommandAudit('offline-run:0')
        audit.bound = True
        with audit.scope(), interaction_driver.attempt_audit() as observed:
            devtools.evaluate('window.location.reload()')
            audit.collect(devtools)
        self.assertTrue(any('storage denied at destruction boundary' in problem for problem, _ in audit.interruptions))
        self.assertTrue(any('storage denied at destruction boundary' in str(error) for _operation, error in observed))

    def test_late_outgoing_evidence_is_attributed_to_its_owner(self):
        devtools = ReadinessDriver()
        devtools.evaluate = Mock(return_value=['unmodeled_probe'])
        audit = interaction_driver.CommandAudit('offline-run:0')
        audit.bound = True
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            self.assertEqual(harness.collect_outgoing_audit(devtools, audit, 'UI-32 previous owner'), 1)
            self.assertEqual(harness.collect_outgoing_audit(devtools, audit, 'UI-32 previous owner'), 0)
        self.assertIn('FAIL UI-32 previous owner (outgoing target audit)', output.getvalue())
        self.assertEqual(len(audit.failures), 1)


if __name__ == '__main__':
    unittest.main()
