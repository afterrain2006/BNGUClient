"""Repeatable local 1080p60 A/B test; timings exclude camera and display scanout.

Requires a built native-video BNGUClient and FFmpeg. Creates its own cache,
never connects MQTT, and sends only to loopback UDP 3335.
"""
import argparse
import bisect
import csv
import ctypes
import json
import os
from pathlib import Path
import re
import socket
import statistics
import subprocess
import time


def generate(ffmpeg, clip):
    # Luma barcode: sync 101, ten frame-index bits, sync 010. Blocks survive
    # the old path's 1920 -> 720 resize and lossy JPEG re-encoding.
    filters = ['drawbox=x=32:y=8:w=768:h=48:color=black:t=fill']
    for bit in range(16):
        filters.append(f"drawbox=x={32+48*bit}:y=8:w=48:h=48:color=white:t=fill:enable='bitand(n*8+16389,{1<<bit})'")
    subprocess.run([str(ffmpeg), '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i',
        'testsrc2=size=1920x1080:rate=60', '-vf', ','.join(filters), '-t', '5', '-an',
        '-c:v', 'libx265', '-preset', 'ultrafast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p',
        '-x265-params', 'keyint=60:min-keyint=60:scenecut=0:bframes=0:aud=1:repeat-headers=1:pools=4:log-level=error',
        '-f', 'hevc', '-y', str(clip)], check=True)


def access_units(clip):
    data = clip.read_bytes()
    starts = [(m.start(), m.end()) for m in re.finditer(b'\x00\x00(?:\x00)?\x01', data)]
    aud = [start for start, end in starts if ((data[end] >> 1) & 63) == 35]
    if len(aud) != 300:
        raise ValueError(f'Expected 300 access units, got {len(aud)}')
    aud[0] = 0
    return [data[start:(aud[i+1] if i+1 < len(aud) else len(data))] for i, start in enumerate(aud)]


def send(units, seconds, log, drop_fragment_frame=-1, fps=60, start_sequence=0):
    import struct
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sent = []
    ctypes.windll.winmm.timeBeginPeriod(1)
    try:
        begin = time.perf_counter()
        for index in range(round(seconds * fps)):
            target = begin + index / fps
            remaining = target - time.perf_counter()
            if remaining > .001: time.sleep(remaining - .0005)
            while time.perf_counter() < target: pass
            unit = units[index % len(units)]
            sent.append((index, time.time_ns() / 1e6))
            for fragment, offset in enumerate(range(0, len(unit), 1200)):
                if index == drop_fragment_frame and fragment == 1: continue
                sock.sendto(struct.pack('>HHI', (start_sequence + index) & 65535, fragment, len(unit)) + unit[offset:offset+1200], ('127.0.0.1', 3335))
    finally:
        ctypes.windll.winmm.timeEndPeriod(1)
        sock.close()
    with log.open('w', newline='') as f: csv.writer(f).writerows(sent)
    return sent


def summarize(mode, sent, rows, warmup=3):
    sent_by_index = dict(sent)
    by_code = {}
    for index, at in sent: by_code.setdefault(index % 300, []).append(at)
    samples = []
    output_times = []
    for stage, sequence, at in rows:
        sequence, at = int(sequence), float(at)
        if at < sent[0][1] + warmup * 1000: continue
        if mode == 'native' and stage == 'native-browser-ready':
            source = sent_by_index.get(sequence)
        elif mode == 'mjpeg' and stage == 'mjpeg-browser-ready':
            candidates = by_code.get(sequence, [])
            pos = bisect.bisect_right(candidates, at) - 1
            source = candidates[pos] if pos >= 0 else None
        else: continue
        if source is not None and 0 <= at - source < 2000:
            samples.append(at - source)
            output_times.append(at)
    if not samples: return {'mode': mode, 'samples': 0, 'error': 'No matched output frames'}
    ordered = sorted(samples)
    return {'mode': mode, 'samples': len(samples), 'warmup_s': warmup,
        'output_fps': round((len(output_times)-1)*1000 / (output_times[-1]-output_times[0]), 2),
        'latency_ms_mean': round(statistics.mean(samples), 3), 'latency_ms_median': round(statistics.median(samples), 3),
        'latency_ms_p95': round(ordered[min(len(ordered)-1, int(len(ordered)*.95))], 3),
        'latency_ms_min': round(min(samples), 3), 'latency_ms_max': round(max(samples), 3),
        'boundary': 'sender -> WebView requestAnimationFrame observing native present notification' if mode == 'native' else 'sender -> browser decoded image sampled at requestAnimationFrame',
        'camera_encoding_wireless_display_scanout_included': False}


def run(args, mode, units):
    directory = args.output / mode
    directory.mkdir(parents=True, exist_ok=True)
    result_log = directory / 'frames.csv'
    if result_log.exists(): result_log.write_text('')
    env = os.environ.copy()
    env.update(BNGU_VIDEO_BENCH_RENDERER=mode, BNGU_VIDEO_BENCH_LOG=str(result_log.resolve()),
        BNGUCLIENT_CACHE_DIR=str((directory / 'cache').resolve()), BNGUCLIENT_FFMPEG_PATH=str(args.ffmpeg.resolve()),
        BNGUCLIENT_VIDEO_MAX_HEIGHT=str(args.legacy_max_height), BNGUCLIENT_MJPEG_MAX_HEIGHT=str(args.legacy_max_height),
        BNGUCLIENT_LOG='info')
    if args.gpu: env['BNGU_NATIVE_GPU'] = args.gpu
    startup = subprocess.STARTUPINFO()
    startup.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    startup.wShowWindow = 0
    with (directory / 'client.log').open('w', encoding='utf-8') as log:
        process = subprocess.Popen([str(args.exe.resolve())], env=env, stdout=log, stderr=log, startupinfo=startup, cwd=args.exe.parent)
        try:
            deadline = time.monotonic() + 25
            while time.monotonic() < deadline:
                if process.poll() is not None: raise RuntimeError(f'Client exited {process.returncode}; inspect {directory}/client.log')
                if 'UDP listening' in (directory / 'client.log').read_text(encoding='utf-8', errors='replace'): break
                time.sleep(.2)
            else: raise RuntimeError('Client did not start UDP within 25 seconds')
            sent = send(units, args.seconds, directory / 'sender.csv', args.drop_fragment_frame)
            time.sleep(.5)
            rows = list(csv.reader(result_log.open())) if result_log.exists() else []
            result = summarize(mode, sent, rows)
            result['dropped_fragment_at_source_frame'] = args.drop_fragment_frame if args.drop_fragment_frame >= 0 else None
            (directory / 'summary.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
            print(json.dumps(result), flush=True)
            if args.inspect:
                print(f'Leaving {mode} window open for inspection for {args.inspect} seconds', flush=True)
                # Keep the same paced source running while inspecting the UI.
                send(units, args.inspect, directory / 'inspection-sender.csv')
            return result
        finally:
            if process.poll() is None:
                process.terminate()
                try: process.wait(timeout=5)
                except subprocess.TimeoutExpired: process.kill(); process.wait()


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--exe', type=Path, required=True)
    p.add_argument('--ffmpeg', type=Path, required=True)
    p.add_argument('--output', type=Path, required=True)
    p.add_argument('--mode', choices=['native', 'mjpeg', 'both'], default='both')
    p.add_argument('--seconds', type=int, default=20)
    p.add_argument('--gpu', choices=['intel', 'nvidia'])
    p.add_argument('--inspect', type=int, default=0)
    p.add_argument('--legacy-max-height', type=int, default=0, help='0 = compare at full 1080p; 720 = old default output cap')
    p.add_argument('--native-first', action='store_true', help='Reverse the A/B run order')
    p.add_argument('--drop-fragment-frame', type=int, default=-1, help='Optional loopback loss injection: drop one fragment in the specified source frame')
    args = p.parse_args()
    args.exe = args.exe.resolve(); args.ffmpeg = args.ffmpeg.resolve(); args.output = args.output.resolve()
    args.output.mkdir(parents=True, exist_ok=True)
    clip = args.output / '1080p60-frame-code.h265'
    if not clip.exists(): generate(args.ffmpeg, clip)
    units = access_units(clip)
    modes = ['mjpeg', 'native'] if args.mode == 'both' else [args.mode]
    if args.native_first: modes.reverse()
    results = [run(args, mode, units) for mode in modes]
    (args.output / 'summary.json').write_text(json.dumps(results, indent=2), encoding='utf-8')
