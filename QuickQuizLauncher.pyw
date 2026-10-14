# -*- coding: utf-8 -*-
import os
import sys
import subprocess
import webbrowser
import threading
import time
from pathlib import Path

PORT = 8788
URL = f"http://localhost:{PORT}"
ROOT_DIR = Path(__file__).resolve().parent
PUBLIC_DIR = ROOT_DIR / "public"

def check_wrangler():
    try:
        res = subprocess.run(["npx", "--version"], capture_output=True, text=True, shell=True)
        return res.returncode == 0
    except Exception:
        return False

def run_server():
    use_wrangler = check_wrangler()
    if use_wrangler:
        cmd = ["npx", "wrangler", "pages", "dev", "public", "--port", str(PORT)]
    else:
        cmd = [sys.executable, "-m", "http.server", str(PORT), "-d", str(PUBLIC_DIR)]
    
    subprocess.Popen(cmd, cwd=str(ROOT_DIR), shell=True)

def main():
    server_thread = threading.Thread(target=run_server, daemon=True)
    server_thread.start()
    
    time.sleep(1.2)
    webbrowser.open(URL)
    time.sleep(2)

if __name__ == "__main__":
    main()
