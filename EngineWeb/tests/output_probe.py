"""Optional acceptance probe. Keeps only spectral measurements, never recordings."""
import time
import numpy as np
import soundcard as sc


rate = 48000
speaker = sc.default_speaker()
loopback = sc.get_microphone(speaker.id, include_loopback=True)
with loopback.recorder(samplerate=rate, channels=2) as recorder:
    def band():
        samples = recorder.record(numframes=4800)
        spectrum = abs(np.fft.rfft(samples * np.hanning(len(samples))[:, None], axis=0))
        peak = spectrum[44, :].max()
        nearby = np.median(spectrum[37:52, :], axis=0).max()
        return peak / (len(samples) / 4), peak / max(nearby, 1e-8)

    baseline = max(band()[0] for _ in range(3))
    print("READY", flush=True)
    values = []
    until = time.monotonic() + 2.8
    while time.monotonic() < until:
        values.append(band())
    detected = sum(a > max(0.00005, baseline * 4) and ratio > 10 for a, ratio in values)
    print(f"WASAPI 440 Hz: {detected} windows, peak {max(a for a, _ in values):.6f}, baseline {baseline:.6f}")
    if detected < 3:
        raise SystemExit(1)
