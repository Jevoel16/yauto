"""Reads lines with Kokoro, offline. Fields arrive on stdin, each one ended by a zero byte."""
import os
import sys
import wave

sys.stdin.reconfigure(encoding="utf-8")
folder, *fields = sys.stdin.read().split("\0")[:-1]
try:
    import numpy as np
    from kokoro_onnx import Kokoro

    kokoro = Kokoro(
        os.path.join(folder, "model", "kokoro-v1.0.onnx"),
        os.path.join(folder, "model", "voices-v1.0.bin"),
    )
except Exception as error:
    sys.exit(f"Kokoro couldn't start: {error}")

for saved, voice, speed, text in zip(*[iter(fields)] * 4):
    if voice not in kokoro.get_voices():
        sys.exit(f"Kokoro has no voice named {voice}")
    language = "en-gb" if voice.startswith("b") else "en-us"
    samples, rate = kokoro.create(text, voice=voice, speed=float(speed), lang=language)
    samples = samples / max(0.01, float(np.abs(samples).max())) * 0.85
    os.makedirs(os.path.dirname(saved) or ".", exist_ok=True)
    with wave.open(saved + ".part", "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(rate)
        out.writeframes((samples * 32767).astype("<i2").tobytes())
    os.replace(saved + ".part", saved)
    print(f"made {os.path.basename(saved)}", flush=True)
