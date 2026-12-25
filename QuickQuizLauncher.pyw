# -*- coding: utf-8 -*-
import ctypes
import shutil
import socket
import subprocess
import sys
import time
import webbrowser
from pathlib import Path

PORT = 8788
HOST = "127.0.0.1"
URL = f"http://localhost:{PORT}"
ROOT_DIR = Path(__file__).resolve().parent
PUBLIC_DIR = ROOT_DIR / "public"
CREATE_NO_WINDOW = 0x08000000 if sys.platform == "win32" else 0


def hide_console_window():
    if sys.platform != "win32":
        return
    try:
        hwnd = ctypes.windll.kernel32.GetConsoleWindow()
        if hwnd:
            ctypes.windll.user32.ShowWindow(hwnd, 0)
    except Exception:
        pass


def is_port_open(host: str, port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.35)
        return sock.connect_ex((host, port)) == 0


def find_npx() -> str | None:
    return shutil.which("npx")


def check_wrangler() -> bool:
    npx_path = find_npx()
    if not npx_path:
        return False
    try:
        res = subprocess.run(
            [npx_path, "--version"],
            capture_output=True,
            text=True,
            creationflags=CREATE_NO_WINDOW,
            timeout=5,
        )
        return res.returncode == 0
    except Exception:
        return False


def start_server_process():
    npx_path = find_npx()
    if npx_path and check_wrangler():
        return subprocess.Popen(
            [npx_path, "wrangler", "pages", "dev", "public", "--port", str(PORT)],
            cwd=str(ROOT_DIR),
            creationflags=CREATE_NO_WINDOW,
        )
    return subprocess.Popen(
        [sys.executable, "-m", "http.server", str(PORT), "-d", str(PUBLIC_DIR)],
        cwd=str(ROOT_DIR),
        creationflags=CREATE_NO_WINDOW,
    )


def wait_for_server(timeout_sec: float = 18.0) -> bool:
    deadline = time.monotonic() + timeout_sec
    while time.monotonic() < deadline:
        if is_port_open(HOST, PORT):
            return True
        time.sleep(0.25)
    return False


def main():
    hide_console_window()
    if is_port_open(HOST, PORT):
        webbrowser.open(URL)
        return

    proc = start_server_process()
    if wait_for_server():
        webbrowser.open(URL)

    try:
        proc.wait()
    except KeyboardInterrupt:
        proc.terminate()


if __name__ == "__main__":
    main()
