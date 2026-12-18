"""Measure the four XY regions and the rendered release envelope in WASAPI."""
import json
import sys

import numpy as np
import soundfile as sf


def fixture(path):
    rate = 48000
    t = np.arange(2 * rate) / rate
    sf.write(path, .22 * np.sin(2 * np.pi * 320 * t) + .17 * np.sin(2 * np.pi * 4800 * t),
             rate, subtype="PCM_16")


def verify(path, marks):
    data, rate = sf.read(path, always_2d=True)
    assert data.shape[1] == 2, "Stereo capture is required for pan"

    def segment(start, end):
        return data[round(start * rate):round(end * rate)]

    balances, color, pitches = [], [], []
    for spec in marks['scopes']:
        part = segment(spec['start'] + .35, spec['end'] - .045)
        assert len(part) > rate / 4
        channel_rms = np.sqrt(np.mean(part ** 2, axis=0))
        balances.append(20 * np.log10((channel_rms[0] + 1e-12) / (channel_rms[1] + 1e-12)))
        mono = part[:, channel_rms.argmax()]
        bins = np.abs(np.fft.rfft(mono * np.hanning(len(mono))))
        hz = np.fft.rfftfreq(len(mono), 1 / rate)
        fundamental = (hz > 180) & (hz < 650)
        pitches.append(hz[fundamental][np.argmax(bins[fundamental])])
        assert abs(pitches[-1] - 320 * spec['speed']) < 7, (spec, pitches)
        color.append(20 * np.log10(bins[fundamental].max() / bins[hz > 2000].max()))
    assert balances[0] > 8 and balances[1] < -8, balances
    assert abs(balances[2]) < 1.2, balances
    assert color[2] - color[3] > 18, color

    def ramp_duration(at, duration):
        reference = np.sqrt(np.mean(segment(at - .25, at - .05) ** 2))
        assert reference > .015
        width = round(rate * .005)
        part = segment(at, at + duration + .35)
        blocks = part[:len(part) // width * width].reshape(-1, width, 2)
        envelope = np.sqrt(np.mean(blocks ** 2, axis=(1, 2))) / reference
        times = (np.arange(len(blocks)) + .5) * .005
        # Estimate both endpoints from the slope. Device latency adds an offset to both.
        ramp = (envelope > .15) & (envelope < .85)
        assert np.count_nonzero(ramp) >= 5, (duration, envelope)
        slope, intercept = np.polyfit(times[ramp], envelope[ramp], 1)
        estimated = -1 / slope
        assert np.max(abs(slope * times[ramp] + intercept - envelope[ramp])) < .1, duration
        assert abs(estimated - duration) < max(.025, duration * .12), (estimated, duration)
        assert envelope[-10:].max() < 1e-3
        return round(estimated * 1000)

    short = ramp_duration(marks['shortRelease'], .060)
    long = ramp_duration(marks['longRelease'], 1.2)
    assert abs(segment(marks['cancel'] + .35, marks['cancel'] + .6)).max() < .001
    print(f"PASS four XY pitches {np.round(pitches, 1)} Hz, left/right balance "
          f"{balances[0]:+.1f}/{balances[1]:+.1f} dB, highpass removed {color[2]-color[3]:.1f} dB "
          f"of low tone. Release envelopes {short} and {long} ms. Cancel silenced retriggered voices.")


if __name__ == '__main__':
    if sys.argv[1] == 'fixture':
        fixture(sys.argv[2])
    else:
        verify(sys.argv[2], json.loads(sys.argv[3]))
