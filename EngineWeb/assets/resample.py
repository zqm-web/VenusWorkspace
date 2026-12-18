"""Audio sample-rate conversion shared by Workspace playback tools."""
import math


def convert_rate(samples, rate, target):
    from scipy.signal import resample_poly
    divisor = math.gcd(rate, target)
    return samples if rate == target else resample_poly(samples, target // divisor, rate // divisor, axis=0)
