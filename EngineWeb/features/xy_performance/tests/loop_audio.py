"""Measure pitch, silence and dropouts in an isolated Host's process loopback."""
import json
import sys

import numpy as np
import soundfile as sf


def main():
    stereo, rate = sf.read(sys.argv[1], always_2d=True)
    marks = json.loads(sys.argv[2])
    audio = stereo[:, np.argmax(np.max(np.abs(stereo), axis=0))]

    def segment(start, end):
        part = audio[round(start * rate):round(end * rate)]
        assert len(part) > rate // 10, (start, end, len(audio) / rate)
        return part

    def pitch(start, end):
        # Estimate the fundamental from the harmonic series in the motor spectrum.
        part = segment(start, end)
        spectrum = np.abs(np.fft.rfft(part * np.hanning(len(part))))
        hz = np.fft.rfftfreq(len(part), 1 / rate)
        candidates = np.arange(50, 275, .25)
        scores = sum(np.interp(candidates * harmonic, hz, spectrum) / harmonic
                     for harmonic in (1, 2, 3, 4))
        return float(candidates[np.argmax(scores)])

    def rms_windows(part, ms=10):
        width = round(rate * ms / 1000)
        blocks = part[:len(part) // width * width].reshape(-1, width)
        return np.sqrt(np.mean(blocks ** 2, axis=1))

    first = pitch(marks['down'] + 1, marks['down'] + 2)
    fast = pitch(marks['fast'] + .25, marks['slow'] - .1)
    last = pitch(marks['slow'] + .25, marks['up'] - .1)
    assert 50 < first < 80 and fast > first * 3 and abs(last - first) < 3, (first, fast, last)
    levels = rms_windows(segment(marks['down'] + .5, marks['fast'] - .1))
    floor = float(np.median(levels)) * .005
    assert levels.min() > max(floor, 1e-6), ('dropout during hold', levels.min(), floor)
    # Each two-second motor loop has 240 fundamental cycles and a repeating load envelope.
    assert (marks['fast'] - marks['down'] - .2) * first / 240 > 3
    nominal = round(240 / first * 100)
    correlations = [np.corrcoef(levels[:-lag], levels[lag:])[0, 1]
                    for lag in range(nominal - 5, nominal + 6)]
    assert max(correlations) > .75, ('motor envelope did not repeat', max(correlations))
    onsets = []
    for key in ('down', 'switchDown','disconnectDown'):
        onset_blocks = rms_windows(segment(marks[key] - .15, marks[key] + .45), 5)
        onsets.append(int(np.flatnonzero(onset_blocks > floor)[0]) * 5 - 150)
    release = None
    for action, end in [('up', 'switchDown'), ('switch', 'disconnectDown'), ('disconnect', 'finish')]:
        levels = rms_windows(segment(marks[action], marks[end] - .1), 5)
        audible = np.flatnonzero(levels > floor)
        assert np.max(levels[-20:]) <= floor, ('still audible', action)
        if action == 'up':
            release = (int(audible[-1]) + 1) * 5 if audible.size else 0
        else:
            levels = rms_windows(segment(marks[action + 'Down'] + .16, marks[action] - .04))
            assert np.max(levels) > floor * 10, ('gesture silent', action)
    print(f'PASS motor {first:.1f} / {fast:.1f} / {last:.1f} Hz, '
          f'{marks["fast"] - marks["down"]:.2f}s held, press to onset {onsets} ms, '
          f'release to silence ~{release} ms; '
          f'switch and disconnect silenced the isolated Host.')


if __name__ == '__main__':
    main()
