#!/usr/bin/env python3
"""Offline lifecycle contracts; simulated resources, never a theme/browser pass."""
from __future__ import annotations

from contextlib import ExitStack, redirect_stdout
import io
import json
from pathlib import Path
import socket
import subprocess
import tempfile
import unittest
import shutil
from unittest.mock import Mock, patch

import plugin_theme_test as theme


class ThemeLifecycleTests(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.root = Path(self.stack.enter_context(tempfile.TemporaryDirectory(
            prefix="plugin-theme-lifecycle-")))
        assets = self.root / "ui/dist/assets"
        assets.mkdir(parents=True)
        (assets / "index-mocked.css").write_text("body { color: black; }", encoding="utf-8")
        self.baseline = self.root / "baseline.css"
        self.baseline.write_text("body { color: black; }", encoding="utf-8")
        self.target = self.root / "target/plugin-temp/theme-parity"
        self.events = []
        self.faults = {}
        self.already_exited = False
        self.differences = False
        self.kind = "baseline"
        self.after_close = None
        self.reader_stays_open = False
        self.socket_stays_open = False
        self.server = Mock(spec=["shutdown", "server_close"])
        self.server.shutdown.side_effect = lambda: self.step("server.shutdown")
        self.server.server_close.side_effect = lambda: self.step("server.server_close")
        self.process = Mock(spec=["pid", "poll", "kill", "wait"])
        self.process.pid = 424242
        self.process.poll.side_effect = lambda: 0 if self.already_exited else None
        self.process.kill.side_effect = lambda: self.step("browser.kill")
        self.process.wait.side_effect = lambda **kw: self.step("browser.wait", 0)
        self.devtools = Mock(spec=["call", "wait_for", "evaluate", "element", "close", "ws"])
        self.devtools.ws.reader.closed = False
        self.devtools.ws.sock.fileno.return_value = 42
        self.devtools.call.side_effect = self.call
        self.devtools.wait_for.side_effect = lambda *a, **kw: self.step("fixture.wait")
        self.devtools.evaluate.side_effect = self.evaluate
        self.devtools.element.return_value = {"x": 1, "y": 2}
        self.devtools.close.side_effect = self.close_devtools
        self.stack.enter_context(patch.multiple(theme, ROOT=self.root, TARGET=self.target,
                                               BASELINE=self.baseline))
        self.stack.enter_context(patch.object(theme.sys, "argv", ["plugin_theme_test.py"]))
        self.stack.enter_context(patch.object(theme.browser, "find_chromium", return_value="mock-browser"))
        self.serve = self.stack.enter_context(patch.object(theme.browser, "serve",
                                                         return_value=(self.server, 12345)))
        self.stack.enter_context(patch.object(theme.browser, "free_port", return_value=12346))
        self.page_target = self.stack.enter_context(patch.object(theme.browser, "page_target",
                                                               return_value="ws://mock/page"))
        self.connect = self.stack.enter_context(patch.object(theme.browser, "DevTools",
                                                           side_effect=self.connect_devtools))
        self.spawn = self.stack.enter_context(patch.object(subprocess, "Popen",
                                                         side_effect=self.spawn_browser))
        # Accidental subprocess or network access is a test failure, not a launch.
        for name in ("run", "check_output", "check_call"):
            self.stack.enter_context(patch.object(subprocess, name,
                side_effect=AssertionError("no real commands in lifecycle tests")))
        self.stack.enter_context(patch.object(socket, "socket",
            side_effect=AssertionError("no real sockets in lifecycle tests")))

    def step(self, event, result=None):
        self.events.append(event)
        if event in self.faults:
            raise self.faults[event]
        return result

    def spawn_browser(self, *args, **kwargs):
        return self.step("browser.spawn", self.process)

    def connect_devtools(self, *args, **kwargs):
        return self.step("DevTools.connect", self.devtools)

    def call(self, method, params=None, **kwargs):
        self.step(method)
        if method == "Page.navigate":
            self.kind = Path(params["url"]).stem
        return {}

    def evaluate(self, expression, **kwargs):
        if "getComputedStyle" in expression:
            return {"color": "white" if self.differences and self.kind == "plugin" else "black"}
        return None

    def close_devtools(self):
        self.step("DevTools.close")
        self.devtools.ws.reader.closed = not self.reader_stays_open
        self.devtools.ws.sock.fileno.return_value = 42 if self.socket_stays_open else -1
        if self.after_close:
            self.after_close()

    def run_harness(self):
        output = io.StringIO()
        with redirect_stdout(output):
            code = theme.main()
        self.output = output.getvalue()
        result = self.target / "result.json"
        self.assertTrue(result.is_file(), "the run must leave a truthful JSON report")
        self.report = json.loads(result.read_text(encoding="utf-8"))
        return code

    def assert_failed(self, code, *messages):
        self.assertNotEqual(code, 0, "incomplete lifecycle must not pass")
        errors = self.report.get("errors", [])
        self.assertTrue(errors, "resource/execution failures must be retained in the report")
        for message in messages:
            self.assertIn(message, json.dumps(errors))

    def assert_server_closed(self):
        self.server.shutdown.assert_called_once_with()
        self.server.server_close.assert_called_once_with()

    def test_success_closes_each_resource_once_and_reaps_the_owned_pid(self):
        self.assertEqual(self.run_harness(), 0)
        self.assertEqual(self.report["cases"], 1620)
        self.assertEqual(self.report["failures"], [])
        self.devtools.close.assert_called_once_with()
        self.process.kill.assert_called_once_with()
        self.process.wait.assert_called_once_with(timeout=10)
        self.assert_server_closed()
        self.assertLess(self.events.index("DevTools.close"), self.events.index("browser.kill"))
        self.spawn.assert_called_once()
        self.assertEqual(self.spawn.call_args.args[0][0], "mock-browser")
        self.assertEqual(self.process.pid, 424242)

    def test_already_exited_owned_process_is_still_waited_without_kill(self):
        self.already_exited = True
        self.assertEqual(self.run_harness(), 0)
        self.process.kill.assert_not_called()
        self.process.wait.assert_called_once_with(timeout=10)
        self.assert_server_closed()

    def test_wait_timeout_is_failed_and_does_not_launch_replacement(self):
        self.faults["browser.wait"] = subprocess.TimeoutExpired("owned-browser", 10)
        self.assert_failed(self.run_harness(), "TimeoutExpired")
        self.process.wait.assert_called_once_with(timeout=10)
        self.spawn.assert_called_once()
        self.assert_server_closed()
        self.assertEqual(len(list((self.root / "target/plugin-temp").glob("plugin-theme-*"))), 1,
                         "retain the profile while its owned process is not reaped")

    def test_kill_error_remains_failed_even_when_wait_succeeds(self):
        self.faults["browser.kill"] = OSError("owned kill failed")
        self.assert_failed(self.run_harness(), "owned kill failed")
        self.process.wait.assert_called_once_with(timeout=10)
        self.assert_server_closed()

    def test_close_error_remains_failed_and_other_resources_are_cleaned(self):
        self.faults["DevTools.close"] = OSError("close failed")
        self.assert_failed(self.run_harness(), "close failed")
        self.devtools.close.assert_called_once_with()
        self.process.wait.assert_called_once_with(timeout=10)
        self.assert_server_closed()

    def test_swallowed_reader_close_error_cannot_pass(self):
        self.reader_stays_open = True
        self.assert_failed(self.run_harness(), "DevTools")
        self.process.wait.assert_called_once_with(timeout=10)
        self.assert_server_closed()

    def test_swallowed_socket_close_error_cannot_pass(self):
        self.socket_stays_open = True
        self.assert_failed(self.run_harness(), "DevTools")
        self.process.wait.assert_called_once_with(timeout=10)
        self.assert_server_closed()

    def test_server_shutdown_error_still_closes_its_socket(self):
        self.faults["server.shutdown"] = OSError("shutdown failed")
        self.assert_failed(self.run_harness(), "shutdown failed")
        self.assert_server_closed()

    def test_server_close_error_is_failed(self):
        self.faults["server.server_close"] = OSError("server close failed")
        self.assert_failed(self.run_harness(), "server close failed")
        self.assert_server_closed()

    def test_launch_failure_cleans_server_and_profile(self):
        self.faults["browser.spawn"] = OSError("launch failed")
        self.assert_failed(self.run_harness(), "launch failed")
        self.assert_server_closed()
        self.process.kill.assert_not_called()
        self.process.wait.assert_not_called()
        self.connect.assert_not_called()
        self.assertFalse(list((self.root / "target/plugin-temp").glob("plugin-theme-*")))

    def test_profile_creation_failure_cleans_server(self):
        with patch.object(theme.tempfile, "mkdtemp", side_effect=OSError("profile failed")):
            self.assert_failed(self.run_harness(), "profile failed")
        self.assert_server_closed()
        self.spawn.assert_not_called()

    def test_port_allocation_failure_cleans_server_and_profile(self):
        with patch.object(theme.browser, "free_port", side_effect=OSError("port failed")):
            self.assert_failed(self.run_harness(), "port failed")
        self.assert_server_closed()
        self.spawn.assert_not_called()

    def test_server_start_failure_is_reported_without_launch(self):
        self.serve.side_effect = OSError("serve failed")
        self.assert_failed(self.run_harness(), "serve failed")
        self.spawn.assert_not_called()
        self.server.shutdown.assert_not_called()

    def test_profile_cleanup_retry_cannot_erase_the_first_failure(self):
        remove = shutil.rmtree
        attempts = []

        def flaky_remove(path):
            attempts.append(path)
            if len(attempts) == 1:
                raise OSError("profile busy")
            remove(path)

        with patch.object(shutil, "rmtree", side_effect=flaky_remove):
            self.assert_failed(self.run_harness(), "profile busy")
        self.assertEqual(len(attempts), 2)
        self.assert_server_closed()

    def test_missing_page_target_never_connects_and_cleans_owned_resources(self):
        self.page_target.return_value = None
        self.assert_failed(self.run_harness(), "page")
        self.connect.assert_not_called()
        self.process.wait.assert_called_once_with(timeout=10)
        self.assert_server_closed()

    def test_devtools_connect_failure_reaps_owned_process_and_closes_server(self):
        self.faults["DevTools.connect"] = OSError("connect failed")
        self.assert_failed(self.run_harness(), "connect failed")
        self.devtools.close.assert_not_called()
        self.process.wait.assert_called_once_with(timeout=10)
        self.assert_server_closed()

    def test_case_timeout_is_failed(self):
        self.faults["fixture.wait"] = TimeoutError("fixture deadline")
        self.assert_failed(self.run_harness(), "fixture deadline")
        self.assertEqual(self.report["cases"], 0)
        self.assert_server_closed()

    def test_cdp_protocol_timeout_is_failed(self):
        self.faults["Page.enable"] = theme.browser.ProtocolError("no reply within 30s")
        self.assert_failed(self.run_harness(), "no reply within 30s")
        self.process.wait.assert_called_once_with(timeout=10)
        self.assert_server_closed()

    def test_timeout_stays_failed_after_successful_cleanup_diagnostic_retry(self):
        self.faults["fixture.wait"] = TimeoutError("first fixture deadline")

        def retry():
            del self.faults["fixture.wait"]
            self.devtools.wait_for("diagnostic retry", "diagnostic")

        self.after_close = retry
        self.assert_failed(self.run_harness(), "first fixture deadline")
        self.assertEqual(self.events.count("fixture.wait"), 2)
        self.assert_server_closed()

    def test_execution_and_multiple_cleanup_errors_are_all_retained(self):
        self.faults.update({
            "fixture.wait": TimeoutError("case timed out"),
            "DevTools.close": OSError("socket close failed"),
            "browser.wait": subprocess.TimeoutExpired("owned-browser", 10),
            "server.shutdown": OSError("shutdown failed"),
        })
        self.assert_failed(self.run_harness(), "case timed out", "socket close failed",
                           "TimeoutExpired", "shutdown failed")
        self.assert_server_closed()
        self.spawn.assert_called_once()

    def test_computed_style_differences_still_fail(self):
        self.differences = True
        self.assertNotEqual(self.run_harness(), 0)
        self.assertEqual(self.report["cases"], 1620)
        self.assertEqual(len(self.report["failures"]), 1620)
        self.assert_server_closed()


if __name__ == "__main__":
    unittest.main()
