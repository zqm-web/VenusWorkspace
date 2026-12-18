"""Generate a two-region reference and verify real XY region, gain and cutoff output."""
import json
import sys

import numpy as np
import soundfile as sf


def fixture(path):
    rate = 48000
    t = np.arange(rate) / rate
    tones = [.30 * np.sin(2 * np.pi * hz * t) + .25 * np.sin(2 * np.pi * 6000 * t)
             for hz in (330, 550)]
    sf.write(path, np.concatenate(tones), rate, subtype='PCM_16')


def verify(path, marks):
    data, rate = sf.read(path, always_2d=True)
    audio = data[:, np.argmax(np.max(np.abs(data), axis=0))]

    def segment(start, end):
        return audio[round(start * rate):round(end * rate)]

    def spectrum(part):
        amplitudes = abs(np.fft.rfft(part * np.hanning(len(part))))
        hz = np.fft.rfftfreq(len(part), 1 / rate)
        low = (hz > 110) & (hz < 1400)
        fundamental = hz[low][np.argmax(amplitudes[low])]
        ratio = np.max(amplitudes[hz > 3500]) / np.max(amplitudes[low])
        return fundamental, ratio

    for event in marks['taps']:
        # Measure the selected half-second clip from its audible onset.
        window = segment(event['at'], event['at'] + .94)
        audible = np.flatnonzero(abs(window) > .01)
        assert len(audible) and .50 < (audible[-1] - audible[0]) / rate < .62
        assert audible[-1] + round(.05 * rate) < len(window)
        assert np.max(abs(window[audible[-1] + round(.02 * rate):])) < .001
        body = window[audible[0] + round(.12 * rate):audible[0] + round(.34 * rate)]
        expected = (330, 550)[event['region']] * event['speed']
        actual, _ = spectrum(body)
        assert abs(actual - expected) < 8, (event, actual, expected)
    loud, quiet, opened = [segment(marks[start] + .25, marks[end] - .1)
                           for start, end in [('loud','quiet'),('quiet','open'),('open','end')]]
    delta = 10 * np.log10(np.mean(quiet ** 2) / np.mean(loud ** 2))
    f1,r1 = spectrum(quiet)
    f2,r2 = spectrum(opened)
    brightness = 20 * np.log10(r2 / r1)
    assert -23 < delta < -18, delta
    assert f2 / f1 > 1.6 and brightness > 12, (f1, f2, brightness)
    print(f"PASS one-shot regions {[t['region']+1 for t in marks['taps']]} matched their reference "
          f"tones after release, then ended. Y gain {delta:.1f} dB, X pitch {f1:.1f} -> {f2:.1f} Hz, "
          f"upper partial +{brightness:.1f} dB relative to fundamental.")


if __name__ == '__main__':
    if sys.argv[1] == 'fixture':
        fixture(sys.argv[2])
    else:
        verify(sys.argv[2],json.loads(sys.argv[3]))
