"""Ceiling check: how much better does staging get with breath-by-breath measurements and
whole-night context, on the clean chest belt? If this is not clearly better than train.py's
baseline, breathing alone is the limit and more engineering will not help.

Run: python research/sleep_model/experiment_rich.py
"""
import glob
import os

import numpy as np
from scipy.signal import butter, find_peaks, sosfiltfilt
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.metrics import cohen_kappa_score, confusion_matrix
from sklearn.model_selection import GroupKFold

HERE = os.path.dirname(os.path.abspath(__file__))
CLASSES = ['Awake', 'Light', 'Deep', 'REM']


def per_minute(chest, fs):
    sos = butter(2, [0.08, 0.7], btype='band', fs=fs, output='sos')
    x = sosfiltfilt(sos, chest)
    peaks, props = find_peaks(x, distance=int(1.5 * fs), prominence=np.std(x) * 0.15)
    times, heights = peaks / fs, props['prominences']
    n = len(x) // (60 * fs)
    out = np.zeros((n, 6))
    for i in range(n):
        lo, hi = i * 60 - 15, (i + 1) * 60 + 15                     # the minute plus 15 s either side
        sel = (times >= lo) & (times < hi)
        gaps = np.diff(times[sel])
        amp = heights[sel]
        seg = chest[i * 60 * fs: (i + 1) * 60 * fs]
        if len(gaps) >= 4:
            out[i] = [60 / np.median(gaps), gaps.std() / gaps.mean(), amp.std() / (amp.mean() + 1e-9),
                      np.abs(np.diff(gaps)).mean() / gaps.mean(), len(gaps), 0]
        out[i, 5] = np.percentile(seg, 97) - np.percentile(seg, 3)   # movement / effort excursion
    return out


def with_context(base):
    n = len(base)
    med = np.median(base, axis=0)
    spread = base.std(axis=0) + 1e-9
    z = (base - med) / spread                                        # relative to this sleeper's own night
    cols = [z]
    for half in (2, 5, 15):                                          # centred windows: 5, 11 and 31 minutes
        pad = np.pad(z, ((half, half), (0, 0)), mode='edge')
        win = np.stack([pad[k: k + n] for k in range(2 * half + 1)])
        cols += [win.mean(axis=0), win.std(axis=0)]
    clock = np.arange(n)[:, None]
    cols += [clock / 60, clock / n]
    return np.hstack(cols).astype(np.float32)


X, y, groups = [], [], []
for index, path in enumerate(sorted(glob.glob(os.path.join(HERE, 'data', '*.npz')))):
    night = np.load(path)
    rows = with_context(per_minute(night['CHEST'].astype(np.float64), int(night['fs'])))
    stage = night['stage']
    n = min(len(rows), len(stage) // 2)
    labels = stage[1: 2 * n: 2]
    keep = labels >= 0
    X.append(rows[:n][keep]); y.append(labels[keep]); groups.append(np.full(keep.sum(), index))
X, y, groups = np.concatenate(X), np.concatenate(y), np.concatenate(groups)

pred = np.zeros(len(y), dtype=int)
for train, test in GroupKFold(n_splits=5).split(X, y, groups):
    model = HistGradientBoostingClassifier(max_iter=300, learning_rate=0.06, random_state=0).fit(X[train], y[train])
    pred[test] = model.predict(X[test])

cm = confusion_matrix(y, pred, labels=[0, 1, 2, 3])
recall = cm.diagonal() / cm.sum(axis=1)
print(f'{len(np.unique(groups))} nights, {X.shape[1]} features')
print(f'4-stage {np.mean(y == pred) * 100:.1f}%  kappa {cohen_kappa_score(y, pred):.2f}  '
      f'asleep/awake {((y == 0) == (pred == 0)).mean() * 100:.1f}%  recall ' + ' '.join(f'{c} {r * 100:.0f}%' for c, r in zip(CLASSES, recall)))
print(cm)
