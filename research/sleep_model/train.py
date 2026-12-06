"""First sleep-stage model from breathing alone.

Uses only what the phone can already compute each minute: breathing rate, how clean the breathing
rhythm is, and a movement score. Everything is expressed relative to the sleeper's own night so
far (no fixed thresholds), and only past minutes are used, so the same model can run live.

Truth labels: sleep-lab stages from PhysioNet Challenge 2018, reduced to four classes.

Run: python research/sleep_model/train.py
"""
import glob
import json
import os

import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.metrics import cohen_kappa_score, confusion_matrix
from sklearn.model_selection import GroupKFold
from sklearn.neural_network import MLPClassifier
from sklearn.preprocessing import StandardScaler

HERE = os.path.dirname(os.path.abspath(__file__))
CLASSES = ['Awake', 'Light', 'Deep', 'REM']
EPOCH_S = 60          # the app scores one-minute epochs
WINDOW_S = 90         # the app fits breathing rate over the last 90 s
ENV_HZ = 5            # ... on a 5 Hz series
MIN_CONF = 0.26       # same floor as estimateBreathRate in sensorEngine.ts


def breath_rate(window, hz=ENV_HZ):
    """Port of estimateBreathRate (sensorEngine.ts): autocorrelation peak between 3 s and 12 s."""
    x = window - window.mean()
    if (x * x).sum() <= 1e-9:
        return 0.0, 0.0
    best_lag, best = 0, -np.inf
    for lag in range(3 * hz, min(12 * hz, len(x) // 2) + 1):
        a, b = x[:-lag], x[lag:]
        denom = np.sqrt((a * a).sum() * (b * b).sum())
        if denom <= 1e-9:
            continue
        score = float((a * b).sum() / denom)
        if score > best * 1.02 or (best_lag == 0 and score > MIN_CONF):
            best, best_lag = score, lag
    if best_lag == 0 or best < MIN_CONF:
        return 0.0, 0.0
    bpm = 60 * hz / best_lag
    if bpm < 4 or bpm > 26:
        return 0.0, 0.0
    return bpm, min(1.0, best)


def mic_like(airflow, fs, rng):
    """What a phone microphone would make of this night's breathing.

    A microphone does not feel the chest move; it hears air rushing, so loudness follows the SPEED
    of airflow (two swells per breath: in and out), sits on top of the room's own noise, and is
    interrupted by other sounds. Each simulated night gets a random room: quiet to noisy, with a
    random number of unrelated loud moments. Overall gain is irrelevant (every feature is relative).
    """
    step = fs // ENV_HZ
    flow = airflow - np.convolve(airflow, np.ones(fs * 20) / (fs * 20), mode='same')  # remove slow drift
    loud = flow ** 2                                                                 # sound power ~ flow speed squared
    loud = np.convolve(loud, np.ones(step) / step, mode='same')[::step]              # 5 Hz envelope
    breath_level = np.percentile(loud, 75) + 1e-9
    floor = breath_level * 10 ** rng.uniform(-1.0, 0.7)       # room noise: 10x quieter to 5x louder than breathing
    envelope = loud + floor * (1 + 0.25 * rng.standard_normal(len(loud))).clip(0.2)
    for _ in range(rng.integers(5, 60)):                       # doors, cars, a partner turning over
        at = rng.integers(0, len(envelope))
        length = rng.integers(ENV_HZ, ENV_HZ * 20)
        envelope[at: at + length] += floor * rng.uniform(3, 30)

    # The phone subtracts the room's quiet level (breathBandLevel in sensorMath.ts). Same here:
    # the quiet level is the 20th percentile of each minute, oversubtracted, then amplitude.
    per_minute = ENV_HZ * 60
    quiet = np.repeat([np.percentile(envelope[i: i + per_minute], 20) for i in range(0, len(envelope), per_minute)], per_minute)
    margin = rng.choice([0, 1, 1.5, 2.5])  # the phone picks whichever margin reads cleanest; train on all of them
    return np.sqrt(np.clip(envelope - margin * quiet[: len(envelope)], 0, None))


def past(values, i, n):
    return values[max(0, i - n + 1): i + 1]


FEATURES = [
    'rate_vs_own_median', 'rate_known', 'rhythm_clean', 'rate_change',
    'rate_spread_5min', 'rate_spread_20min', 'rhythm_clean_5min', 'rate_known_5min',
    'movement_rank', 'movement_rank_5min', 'movement_rank_20min', 'hours_in_bed',
]


def night_features(series):
    """One row per minute from a 5 Hz series. Everything is causal: minute i only sees minutes 0..i."""
    per_epoch = EPOCH_S * ENV_HZ
    n = len(series) // per_epoch
    bpm, conf, moved = np.zeros(n), np.zeros(n), np.zeros(n)
    for i in range(n):
        end = (i + 1) * per_epoch
        window = series[max(0, end - WINDOW_S * ENV_HZ): end]
        bpm[i], conf[i] = breath_rate(window)
        minute = series[i * per_epoch: end]
        moved[i] = np.percentile(minute, 97) - np.percentile(minute, 3)  # big excursions = body movement

    rows = np.zeros((n, len(FEATURES)), dtype=np.float32)
    known = bpm > 0
    ratio = np.ones(n)
    change = np.zeros(n)
    rank = np.zeros(n)
    for i in range(n):
        seen = bpm[: i + 1][known[: i + 1]]
        baseline = np.median(seen) if len(seen) >= 10 else 0
        if known[i] and baseline > 0:
            ratio[i] = bpm[i] / baseline
        if i > 0 and known[i] and known[i - 1]:
            change[i] = abs(bpm[i] - bpm[i - 1]) / max(bpm[i - 1], 1e-6)
        rank[i] = (moved[: i + 1] <= moved[i]).mean()  # where this minute's movement sits in the night so far

        def spread(k):
            window = past(ratio, i, k)[past(known, i, k)]
            return window.std() if len(window) >= 3 else 0.0

        rows[i] = [
            ratio[i], known[i], conf[i], change[i],
            spread(5), spread(20), past(conf, i, 5).mean(), past(known, i, 5).mean(),
            rank[i], past(rank, i, 5).mean(), past(rank, i, 20).mean(), i / 60,
        ]
    return rows


def load(source):
    """source: 'belt' (the chest belt as recorded) or 'mic' (simulated phone microphone)."""
    rng = np.random.default_rng(0)
    X, y, groups = [], [], []
    for index, path in enumerate(sorted(glob.glob(os.path.join(HERE, 'data', '*.npz')))):
        night = np.load(path)
        fs = int(night['fs'])
        if source == 'mic':
            rows = night_features(mic_like(night['AIRFLOW'], fs, rng))
        else:
            rows = night_features(night['CHEST'][:: fs // ENV_HZ])
        stage30 = night['stage']
        n = min(len(rows), len(stage30) // 2)
        labels = stage30[1: 2 * n: 2]  # the 30 s epoch that ends each minute
        keep = labels >= 0
        X.append(rows[:n][keep])
        y.append(labels[keep])
        groups.append(np.full(keep.sum(), index))
    return np.concatenate(X), np.concatenate(y), np.concatenate(groups)


def transition_matrix(y, groups):
    counts = np.ones((4, 4))
    for g in np.unique(groups):
        seq = y[groups == g]
        np.add.at(counts, (seq[:-1], seq[1:]), 1)
    return counts / counts.sum(axis=1, keepdims=True)


def forward_filter(probs, trans, prior):
    """Live smoothing: belief after each minute, using only the past."""
    out = np.zeros_like(probs)
    belief = prior.copy()
    for t, p in enumerate(probs):
        belief = (belief @ trans) * (p / prior)
        belief /= belief.sum()
        out[t] = belief
    return out.argmax(axis=1)


def viterbi(probs, trans, prior):
    """Whole-night smoothing: the single most plausible stage sequence."""
    emit = np.log(probs / prior + 1e-12)
    logt = np.log(trans)
    score = np.log(prior) + emit[0]
    back = np.zeros((len(probs), 4), dtype=int)
    for t in range(1, len(probs)):
        cand = score[:, None] + logt
        back[t] = cand.argmax(axis=0)
        score = cand.max(axis=0) + emit[t]
    path = [int(score.argmax())]
    for t in range(len(probs) - 1, 0, -1):
        path.append(int(back[t][path[-1]]))
    return np.array(path[::-1])


def report(name, truth, predicted):
    cm = confusion_matrix(truth, predicted, labels=[0, 1, 2, 3])
    recall = cm.diagonal() / cm.sum(axis=1).clip(min=1)
    sleep_wake = ((truth == 0) == (predicted == 0)).mean()
    print(f'{name:34} 4-stage {np.mean(truth == predicted) * 100:5.1f}%  kappa {cohen_kappa_score(truth, predicted):.2f}  '
          f'asleep/awake {sleep_wake * 100:5.1f}%  recall ' + ' '.join(f'{c} {r * 100:.0f}%' for c, r in zip(CLASSES, recall)))
    return cm


def main():
    for source in ['belt', 'mic']:
        print(f'=== input: {"chest belt (clean)" if source == "belt" else "simulated phone microphone (random rooms)"} ===')
        evaluate(source)


def evaluate(source):
    X, y, groups = load(source)
    nights = len(np.unique(groups))
    print(f'{nights} nights, {len(y)} minutes; class share ' + ' '.join(f'{c} {np.mean(y == i) * 100:.0f}%' for i, c in enumerate(CLASSES)))
    if nights < 10:
        print('Too few nights to evaluate yet.')
        return

    pred = {k: np.zeros(len(y), dtype=int) for k in ['boost', 'mlp', 'mlp_live', 'mlp_night']}
    for train, test in GroupKFold(n_splits=5).split(X, y, groups):  # whole nights held out, never split
        scaler = StandardScaler().fit(X[train])
        prior = np.bincount(y[train], minlength=4) / len(train)
        trans = transition_matrix(y[train], groups[train])

        boost = HistGradientBoostingClassifier(max_iter=200, learning_rate=0.08, random_state=0).fit(X[train], y[train])
        pred['boost'][test] = boost.predict(X[test])

        mlp = MLPClassifier(hidden_layer_sizes=(32, 16), max_iter=200, early_stopping=True, random_state=0)
        mlp.fit(scaler.transform(X[train]), y[train])
        probs = mlp.predict_proba(scaler.transform(X[test]))
        pred['mlp'][test] = probs.argmax(axis=1)
        for g in np.unique(groups[test]):
            rows = np.where(groups == g)[0]
            rows = rows[np.isin(rows, test)]
            p = probs[np.searchsorted(test, rows)]
            pred['mlp_live'][rows] = forward_filter(p, trans, prior)
            pred['mlp_night'][rows] = viterbi(p, trans, prior)

    print()
    report('always "Light" (no model)', y, np.ones_like(y))
    report('boosted trees (accuracy ceiling)', y, pred['boost'])
    report('small network, minute by minute', y, pred['mlp'])
    report('small network + live smoothing', y, pred['mlp_live'])
    cm = report('small network + whole-night', y, pred['mlp_night'])
    print('\nConfusion (rows = truth, columns = predicted):', CLASSES)
    print(cm)

    if source != 'mic':
        return
    # Final model on everything, exported for the app (the microphone-like version).
    scaler = StandardScaler().fit(X)
    mlp = MLPClassifier(hidden_layer_sizes=(32, 16), max_iter=200, early_stopping=True, random_state=0)
    mlp.fit(scaler.transform(X), y)
    export = {
        'features': FEATURES, 'classes': CLASSES, 'nights': int(nights),
        'mean': scaler.mean_.round(5).tolist(), 'scale': scaler.scale_.round(5).tolist(),
        'weights': [w.round(4).tolist() for w in mlp.coefs_], 'biases': [b.round(4).tolist() for b in mlp.intercepts_],
        'prior': (np.bincount(y, minlength=4) / len(y)).round(4).tolist(),
        'transitions': transition_matrix(y, groups).round(4).tolist(),
    }
    with open(os.path.join(HERE, 'model.json'), 'w') as fh:
        json.dump(export, fh)
    print(f'\nSaved model.json ({os.path.getsize(os.path.join(HERE, "model.json")) / 1024:.0f} kB)')


if __name__ == '__main__':
    main()
