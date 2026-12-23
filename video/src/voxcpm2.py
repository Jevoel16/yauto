"""Reads lines with VoxCPM2 through a local llama.cpp server. Fields arrive on stdin, each ended by a zero byte."""
import base64
import io
import json
import math
import os
import socket
import subprocess
import sys
import time
import urllib.request
import wave

import numpy as np

# The house voices are made once from these words, then every line copies the same guide clip.
GUIDES = {
    "main": (202, "A young Filipino man, native Tagalog speaker, natural relaxed talking voice, soft and friendly, close to the microphone, calm, not a radio announcer"),
    "second": (311, "A Filipino man in his thirties, native Tagalog speaker, deep warm voice, calm and serious, natural talking voice, close to the microphone"),
    "warm": (412, "A young Filipina woman, native Tagalog speaker, sweet warm voice, gentle and relaxed, natural talking voice, close to the microphone"),
}
GREETING = "Kumusta. Ako nga pala 'yung magkukuwento sa 'yo ngayon. Upo ka lang diyan, relax ka lang, tapos makinig ka."
TAKES = 3

sys.stdin.reconfigure(encoding="utf-8")
folder, *fields = sys.stdin.read().split("\0")[:-1]
server_file = os.path.join(folder, "bin", "llama-server.exe")


def start():
    listed = subprocess.run([server_file, "--list-devices"], capture_output=True, text=True)
    cards = [line.split(":")[0].strip() for line in (listed.stdout + listed.stderr).splitlines() if "NVIDIA" in line]
    with socket.socket() as free:
        free.bind(("127.0.0.1", 0))
        port = free.getsockname()[1]
    model = os.path.join(folder, "model", "VoxCPM2-Q8_0.gguf")
    sound = os.path.join(folder, "model", "mmproj-VoxCPM2-BF16.gguf")
    command = [server_file, "-m", model, "-mm", sound, "-ngl", "99", "--host", "127.0.0.1", "--port", str(port)]
    if cards:
        command += ["-dev", cards[0]]
    server = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return server, f"http://127.0.0.1:{port}"


def wait(server, address):
    for _ in range(240):
        if server.poll() is not None:
            sys.exit("VoxCPM2 couldn't start. Close games and other apps that use the graphics card, then try again")
        try:
            with urllib.request.urlopen(address + "/health", timeout=3) as reply:
                if reply.status == 200:
                    return
        except OSError:
            time.sleep(0.5)
    sys.exit("VoxCPM2 took too long to start")


def speak(address, text, seed, guide=None):
    body = {"input": text, "seed": seed}
    if guide:
        with open(guide, "rb") as clip:
            body["speaker_ref_b64"] = base64.b64encode(clip.read()).decode()
    request = urllib.request.Request(address + "/tts", json.dumps(body).encode(), {"content-type": "application/json"})
    with urllib.request.urlopen(request, timeout=300) as reply:
        return reply.read()


def fit(sound, letters, pace, energy):
    """Lower is better: the right pace first, then loud takes for lively moods and soft ones for quiet moods."""
    with wave.open(io.BytesIO(sound)) as clip:
        rate = clip.getframerate()
        samples = np.frombuffer(clip.readframes(clip.getnframes()), "<i2").astype(float) / 32768
    seconds = max(0.1, len(samples) / rate)
    blocks = np.array_split(samples, max(1, int(seconds / 0.03)))
    levels = np.array([math.sqrt(float(np.mean(block**2)) + 1e-12) for block in blocks])
    spoken = levels[levels > levels.max() * 0.12]
    loudness = 20 * math.log10(math.sqrt(float(np.mean(spoken**2))))
    return abs(math.log(letters / seconds / pace)) * 10 - energy * loudness * 0.35


def keep(sound, file):
    os.makedirs(os.path.dirname(file) or ".", exist_ok=True)
    with open(file + ".part", "wb") as out:
        out.write(sound)
    os.replace(file + ".part", file)


def main():
    server, address = start()
    try:
        wait(server, address)
        for saved, voice, direction, pace, energy, text in zip(*[iter(fields)] * 6):
            guide = os.path.join(folder, "voices", voice + ".wav")
            if not os.path.exists(guide):
                if voice not in GUIDES:
                    sys.exit(f"there is no guide recording {guide}")
                seed, words = GUIDES[voice]
                keep(speak(address, f"({words}){GREETING}", seed), guide)
            line = f"({direction}){text}" if direction else text
            takes = [speak(address, line, seed * 7, guide) for seed in range(1, TAKES + 1)]
            keep(min(takes, key=lambda take: fit(take, len(text), float(pace), float(energy))), saved)
            print("made a line", flush=True)
    except OSError as error:
        sys.exit(f"VoxCPM2 stopped: {error}")
    finally:
        server.kill()
        server.wait()


main()
