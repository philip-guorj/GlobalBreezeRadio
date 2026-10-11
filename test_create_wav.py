#!/usr/bin/env python3
"""Generate a short test WAV file (3 sec 16kHz sine wave)"""
import struct, math, os, sys

sys.stdout.reconfigure(encoding='utf-8', errors='replace')

SAMPLE_RATE = 16000
DURATION = 3.0
NUM_SAMPLES = int(SAMPLE_RATE * DURATION)

# Generate 440Hz sine wave
samples = []
for i in range(NUM_SAMPLES):
    t = i / SAMPLE_RATE
    val = int(16000 * math.sin(2 * math.pi * 440 * t))
    samples.append(val)

out_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'test_audio.wav')
with open(out_path, 'wb') as f:
    data_size = NUM_SAMPLES * 2
    f.write(b'RIFF')
    f.write(struct.pack('<I', 36 + data_size))
    f.write(b'WAVE')
    f.write(b'fmt ')
    f.write(struct.pack('<I', 16))
    f.write(struct.pack('<H', 1))
    f.write(struct.pack('<H', 1))
    f.write(struct.pack('<I', SAMPLE_RATE))
    f.write(struct.pack('<I', SAMPLE_RATE * 2))
    f.write(struct.pack('<H', 2))
    f.write(struct.pack('<H', 16))
    f.write(b'data')
    f.write(struct.pack('<I', data_size))
    for s in samples:
        f.write(struct.pack('<h', s))

print(f"OK: {out_path} ({data_size/1024:.1f} KB, {DURATION}s)")
