"""Compare an instrumented peer client with BNGU's native GPU video.

Both receive the same pre-encoded 1080p60 Annex-B access units on loopback.
The peer patch only boots the normal Dashboard path and reports the frame
barcode after its original Canvas draw. Its Rust pipeline is unmodified.
"""
import argparse
import csv
from collections import Counter
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import threading
import time

spec = importlib.util.spec_from_file_location('video_compare', Path(__file__).with_name('compare.py'))
common = importlib.util.module_from_spec(spec)
spec.loader.exec_module(common)


class Collector(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        size = int(self.headers.get('Content-Length', '0'))
        if not 0 < size < 1_000_000:
            self.send_error(400)
            return
        body = self.rfile.read(size).decode('ascii')
        with self.server.output.open('a', encoding='ascii') as output:
            output.write(body)
        self.send_response(204)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.end_headers()


def run_peer(args, units):
    directory = args.output / 'peer'
    cache = directory / 'cache'
    cache.mkdir(parents=True, exist_ok=True)
    frames = directory / 'frames.csv'
    frames.write_text('')
    server = ThreadingHTTPServer(('127.0.0.1', 0), Collector)
    server.output = frames
    threading.Thread(target=server.serve_forever, daemon=True).start()
    (cache / 'settings.json').write_text(json.dumps({'codexVideoBenchmark': {'collectorPort': server.server_address[1]}}))
    env = os.environ.copy()
    env.update(SHARK_CACHE_DIR=str(cache.resolve()), SHARK_FFMPEG_PATH=str(args.ffmpeg),
        SHARK_VIDEO_MAX_HEIGHT=str(args.peer_max_height), SHARK_LOG='info', RUST_LOG='info')
    startup = subprocess.STARTUPINFO()
    startup.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    startup.wShowWindow = 0
    with (directory / 'client.log').open('w', encoding='utf-8') as log:
        process = subprocess.Popen([str(args.peer_exe)], env=env, stdout=log, stderr=log,
            startupinfo=startup, cwd=args.peer_root)
        try:
            deadline = time.monotonic() + 35
            while time.monotonic() < deadline:
                if process.poll() is not None:
                    raise RuntimeError(f'Peer exited {process.returncode}; see {directory}/client.log')
                if 'UDP listening' in (directory / 'client.log').read_text(encoding='utf-8', errors='replace'):
                    break
                time.sleep(.2)
            else:
                raise RuntimeError('Peer did not start UDP within 35 seconds')
            if args.prewarm:
                common.send(units, 8, directory / 'prewarm-sender.csv', fps=15, start_sequence=65536-120)
            sent = common.send(units, args.seconds, directory / 'sender.csv')
            time.sleep(1.1)
            rows = list(csv.reader(frames.open()))
            normalized = [('mjpeg-browser-ready', row[1], row[2]) for row in rows if row[0] == 'peer-canvas-submit']
            result = common.summarize('mjpeg', sent, normalized)
            result.update(mode='peer', boundary='sender -> original peer Canvas draw, before barcode readback',
                source_commit='6acad9c29a2a5895a7afeb8cb1d387a6ea17b1b3', source_resolution=args.source_resolution,
                peer_output_max_height=args.peer_max_height, build='release')
            result['protocol_frame_tag_ahead_histogram'] = dict(Counter(row[1] for row in rows if row[0] == 'peer-metadata-ahead' and float(row[2]) >= sent[0][1] + 3000))
            result['slow_start_prewarm_seconds'] = 8 if args.prewarm else 0
            result['browser_background_throttling_disabled'] = args.unthrottled
            if normalized:
                result['first_observed_output_ms'] = round(float(normalized[0][2]) - sent[0][1], 3)
                result['last_observed_output_ms'] = round(float(normalized[-1][2]) - sent[0][1], 3)
            (directory / 'summary.json').write_text(json.dumps(result, indent=2))
            print(json.dumps(result), flush=True)
            return result
        finally:
            if process.poll() is None:
                process.terminate()
                try: process.wait(timeout=5)
                except subprocess.TimeoutExpired: process.kill(); process.wait()
            server.shutdown()
            server.server_close()


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--peer-exe', type=Path, required=True)
    p.add_argument('--peer-root', type=Path, required=True)
    p.add_argument('--exe', type=Path, required=True, help='BNGU native-video client')
    p.add_argument('--ffmpeg', type=Path, required=True)
    p.add_argument('--clip', type=Path, required=True)
    p.add_argument('--output', type=Path, required=True)
    p.add_argument('--seconds', type=int, default=30)
    p.add_argument('--peer-max-height', type=int, default=0, help='0 = full 1080p; 720 = peer default')
    p.add_argument('--source-resolution', choices=['1920x1080', '1280x720'], default='1920x1080')
    p.add_argument('--native-first', action='store_true')
    p.add_argument('--peer-only', action='store_true')
    p.add_argument('--prewarm', action='store_true', help='Optional 8 seconds at 15fps before the measured 60fps run; report startup issues separately')
    p.add_argument('--unthrottled', action='store_true', help='Apply the same per-process browser background scheduling flags to both apps')
    args = p.parse_args()
    for key in ['peer_exe', 'peer_root', 'exe', 'ffmpeg', 'clip', 'output']:
        setattr(args, key, getattr(args, key).resolve())
    args.output.mkdir(parents=True, exist_ok=True)
    if args.unthrottled:
        os.environ['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS'] = '--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --disable-features=CalculateNativeWinOcclusion'
    units = common.access_units(args.clip)
    # Match the options accepted by the original native A/B launcher.
    args.gpu = None
    args.inspect = 0
    args.legacy_max_height = 0
    args.drop_fragment_frame = -1
    tasks = [lambda: run_peer(args, units)]
    if not args.peer_only:
        tasks.append(lambda: common.run(args, 'native', units))
    if args.native_first: tasks.reverse()
    results = [task() for task in tasks]
    (args.output / 'summary.json').write_text(json.dumps(results, indent=2))
