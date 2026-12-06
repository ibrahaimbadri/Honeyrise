"""The question that matters for the product: can a night's CYCLE LENGTH be recovered from
breathing or movement? Minute-level stage accuracy is not needed for that, only the rhythm.

Truth: the median gap between REM periods in the sleep-lab labels.
Each estimator looks for the strongest repeat between 60 and 130 minutes in a per-minute series.
An estimator is only useful if it beats "everyone is the same" (one constant for all nights).

Run: python research/sleep_model/experiment_cycle.py
"""
import glob
import os

import numpy as np
from scipy.signal import butter, find_peaks, sosfiltfilt
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.model_selection import GroupKFold

HERE = os.path.dirname(os.path.abspath(__file__))


def per_minute(chest, fs):
    sos = butter(2, [0.08, 0.7], btype='band', fs=fs, output='sos')
    x = sosfiltfilt(sos, chest)
    peaks, props = find_peaks(x, distance=int(1.5 * fs), prominence=np.std(x) * 0.15)
    times, heights = peaks / fs, props['prominences']
    n = len(x) // (60 * fs)
    out = np.zeros((n, 6))
    for i in range(n):
        sel = (times >= i * 60 - 15) & (times < (i + 1) * 60 + 15)
        gaps, amp = np.diff(times[sel]), heights[sel]
        seg = chest[i * 60 * fs: (i + 1) * 60 * fs]
        if len(gaps) >= 4:
            out[i] = [60 / np.median(gaps), gaps.std() / gaps.mean(), amp.std() / (amp.mean() + 1e-9),
                      np.abs(np.diff(gaps)).mean() / gaps.mean(), len(gaps), 0]
        out[i, 5] = np.percentile(seg, 97) - np.percentile(seg, 3)
    return out


def with_context(base):
    n = len(base)
    z = (base - np.median(base, axis=0)) / (base.std(axis=0) + 1e-9)
    cols = [z]
    for half in (2, 5, 15):
        pad = np.pad(z, ((half, half), (0, 0)), mode='edge')
        win = np.stack([pad[k: k + n] for k in range(2 * half + 1)])
        cols += [win.mean(axis=0), win.std(axis=0)]
    clock = np.arange(n)[:, None]
    return np.hstack(cols + [clock / 60, clock / n]).astype(np.float32)


def true_cycle(stage):
    """Median gap between REM periods (bouts within 30 min count as one period)."""
    onsets = []
    for i in range(1, len(stage)):
        if stage[i] == 3 and stage[i - 1] != 3 and (not onsets or i - onsets[-1] >= 30):
            onsets.append(i)
    gaps = [b - a for a, b in zip(onsets, onsets[1:]) if 45 <= b - a <= 140]
    return float(np.median(gaps)) if len(gaps) >= 2 else None


def rhythm(series):
    """Strongest repeat between 60 and 130 minutes (autocorrelation of a smoothed series)."""
    x = np.convolve(series - series.mean(), np.ones(15) / 15, mode='same')
    if len(x) < 200 or x.std() < 1e-9:
        return None
    best, best_lag = -np.inf, None
    for lag in range(60, 131):
        a, b = x[:-lag], x[lag:]
        score = (a * b).sum() / (np.sqrt((a * a).sum() * (b * b).sum()) + 1e-12)
        if score > best:
            best, best_lag = score, lag
    return float(best_lag)


nights = []
for path in sorted(glob.glob(os.path.join(HERE, 'data', '*.npz'))):
    d = np.load(path)
    base = per_minute(d['CHEST'].astype(np.float64), int(d['fs']))
    stage = d['stage'][1::2][: len(base)]
    base = base[: len(stage)]
    nights.append({'base': base, 'X': with_context(base), 'stage': stage, 'truth': true_cycle(stage)})

# REM probability for every night from a model that never saw that night.
X = np.concatenate([n['X'][n['stage'] >= 0] for n in nights])
y = np.concatenate([n['stage'][n['stage'] >= 0] for n in nights])
g = np.concatenate([np.full((n['stage'] >= 0).sum(), i) for i, n in enumerate(nights)])
for train, test in GroupKFold(n_splits=5).split(X, y, g):
    model = HistGradientBoostingClassifier(max_iter=300, learning_rate=0.06, random_state=0).fit(X[train], y[train])
    for i in np.unique(g[test]):
        nights[i]['rem_prob'] = model.predict_proba(nights[i]['X'])[:, 3]

usable = [n for n in nights if n['truth'] is not None]
truth = np.array([n['truth'] for n in usable])
print(f'{len(usable)} of {len(nights)} nights have at least three clear REM periods')
print(f'true cycle length: median {np.median(truth):.0f} min, middle half {np.percentile(truth, 25):.0f}-{np.percentile(truth, 75):.0f}, range {truth.min():.0f}-{truth.max():.0f}\n')


def score(name, estimates):
    pairs = [(t, e) for t, e in zip(truth, estimates) if e is not None]
    t, e = np.array([p[0] for p in pairs]), np.array([p[1] for p in pairs])
    corr = np.corrcoef(t, e)[0, 1] if e.std() > 0 else 0.0
    print(f'{name:46} typical error {np.mean(np.abs(t - e)):5.1f} min   follows the truth: {corr:+.2f}   ({len(pairs)} nights)')


score('everyone the same (dataset median)', [float(np.median(truth))] * len(usable))
score('everyone 90 minutes', [90.0] * len(usable))
score('rhythm of predicted REM (breathing model)', [rhythm(n['rem_prob']) for n in usable])
score('rhythm of movement', [rhythm(np.log1p(n['base'][:, 5] / (np.median(n['base'][:, 5]) + 1e-9))) for n in usable])
score('rhythm of breathing irregularity', [rhythm(n['base'][:, 1]) for n in usable])
score('rhythm of breathing rate', [rhythm(n['base'][:, 0]) for n in usable])
score('CHECK: rhythm of the true REM labels', [rhythm((n['stage'] == 3).astype(float)) for n in usable])


def cycle_from_score(series, share):
    """Same method as the truth: call the top `share` of minutes REM, then take the median gap between periods."""
    smooth = np.convolve(series, np.ones(5) / 5, mode='same')
    flagged = np.where(smooth >= np.quantile(smooth, 1 - share), 3, 1)
    return true_cycle(flagged)


print()
for share in (0.10, 0.15, 0.20):
    score(f'REM periods from breathing model (top {share:.0%})', [cycle_from_score(n['rem_prob'], share) for n in usable])
score('REM periods from breathing irregularity (top 15%)', [cycle_from_score(n['base'][:, 1], 0.15) for n in usable])
score('still periods from movement (calmest 15%)', [cycle_from_score(-n['base'][:, 5], 0.15) for n in usable])
score('CHECK: same method on the true REM labels', [true_cycle(np.where(n['stage'] == 3, 3, 1)) for n in usable])
