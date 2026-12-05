"""Milestone 2 "done when": kill the real server process and continue the run on a new one."""

import os
import socket
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import httpx2
import psutil
import pytest

from tests.test_loop import Scripted, call, finish
from tests.test_runs import HOME, PRICING, Browser

BACKEND = Path(__file__).resolve().parent.parent


class FakeAnthropic(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, *replies):
        self.script = Scripted(*replies)
        self.hang = threading.Event()  # when set, the model never answers
        self.hit = threading.Event()
        server = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                body = self.rfile.read(int(self.headers["content-length"]))
                server.hit.set()
                if server.hang.is_set():
                    time.sleep(60)
                    return
                reply = server.script(httpx2.Request("POST", "http://x", content=body))
                self.send_response(reply.status_code)
                self.send_header("content-type", "application/json")
                self.end_headers()
                self.wfile.write(reply.content)

            def log_message(self, *args):
                pass

        super().__init__(("127.0.0.1", 0), Handler)


class Server:
    """A real uvicorn process."""

    def __init__(self, env):
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            self.port = s.getsockname()[1]
        command = [sys.executable, "-m", "uvicorn", "app.main:create_app", "--factory"]
        self.process = subprocess.Popen(  # noqa: S603
            [*command, "--port", str(self.port), "--log-level", "warning"],
            cwd=BACKEND,
            env=os.environ | env,
        )
        self.http = httpx2.Client(
            base_url=f"http://127.0.0.1:{self.port}", timeout=30, trust_env=False
        )
        for _ in range(150):
            try:
                self.http.get("/health")
                return
            except httpx2.TransportError:
                assert self.process.poll() is None, "server exited"
                time.sleep(0.2)
        raise AssertionError("server did not start")

    def kill(self):
        """No clean shutdown. (On Windows the venv's python.exe has the real one as a child.)"""
        try:
            parent = psutil.Process(self.process.pid)
            family = [*parent.children(recursive=True), parent]
        except psutil.NoSuchProcess:
            return
        for process in family:
            process.kill()
        self.process.wait(10)


@pytest.fixture
def lab(supabase, make_token, database_url):
    """lab(replies...) -> (model, start_server). Cleans up every process."""
    cleanup = []

    def build(*replies):
        model = FakeAnthropic(*replies)
        threading.Thread(target=model.serve_forever, args=(0.01,), daemon=True).start()
        cleanup.append(model.shutdown)
        env = {
            "SUPABASE_URL": supabase.url,
            "DATABASE_URL": database_url,
            "ANTHROPIC_API_KEY": "k",
            "ANTHROPIC_BASE_URL": f"http://127.0.0.1:{model.server_port}",
            "ANTHROPIC_MODEL": "claude-opus-5-5",
            "AGENT_LEASE_SECONDS": "2",
        }

        def start(run_id=None):
            server = Server(env)
            cleanup.append(server.kill)
            browser = Browser(server.http, make_token())
            browser.run_id = run_id
            return server, browser

        return model, start

    yield build
    for action in reversed(cleanup):
        action()


READ = call("read_page", "r1")
BUY = call("click", "c1", element_id=2)


def test_run_continues_after_restart_while_waiting_for_approval(lab):
    model, start = lab(READ, BUY, finish("bought"))
    server, browser = start()
    browser.start()
    pending = browser.step(snapshot=HOME)
    assert pending["type"] == "approval_required"
    before = browser.view()
    server.kill()
    assert server.process.poll() is not None

    server, browser = start(browser.run_id)
    assert browser.view() == before  # nothing lost, still waiting for the same approval
    assert browser.approve("c1", True)["type"] == "action"
    server.kill()

    server, browser = start(browser.run_id)  # and once more, while an action is running
    final = browser.step("c1", PRICING)
    assert (final["type"], final["summary"]) == ("final", "bought")
    assert len(model.script.requests) == 3  # no model call was repeated


def test_server_killed_during_a_model_call(lab):
    model, start = lab(READ, finish("recovered"))
    server, browser = start()
    browser.start()
    model.hang.set()

    def request_that_dies():
        try:
            browser.raw_step(snapshot=HOME)
        except httpx2.TransportError:
            pass

    thread = threading.Thread(target=request_that_dies)
    thread.start()
    assert model.hit.wait(10)
    server.kill()
    thread.join(10)
    model.hang.clear()

    server, browser = start(browser.run_id)
    assert browser.view()["next"]["type"] == "retry"
    time.sleep(2.1)  # the dead server's lease runs out
    assert browser.step(snapshot=HOME)["summary"] == "recovered"
    events = [e["type"] for e in browser.view()["events"]]
    assert events.count("observation") == 1
