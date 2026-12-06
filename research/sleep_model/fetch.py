"""Downloads nights from the PhysioNet Challenge 2018 sleep-lab dataset, one at a time, and keeps
only what a phone could plausibly sense: the three breathing channels (downsampled to 10 Hz) and
the true sleep stage for every 30-second epoch. The raw 134 MB file is deleted after each night,
so 100 nights take about 200 MB of disk instead of 13 GB.

Dataset: https://physionet.org/content/challenge-2018/1.0.0/ (Open Data Commons Attribution v1.0)

Run: python research/sleep_model/fetch.py 100
"""
import os
import sys
import tempfile
import time
import urllib.request

import h5py
import numpy as np
from scipy.signal import resample_poly

BASE = 'https://physionet-open.s3.amazonaws.com/challenge-2018/1.0.0/training'
HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, 'data')
FS, OUT_FS, EPOCH_S = 200, 10, 30
CHANNELS = {'ABD': 8, 'CHEST': 9, 'AIRFLOW': 10}  # row order in every record's header
STAGES = {'wake': 0, 'nonrem1': 1, 'nonrem2': 1, 'nonrem3': 2, 'rem': 3}  # 1 = light (N1+N2)


def download(url, path):
    with urllib.request.urlopen(url, timeout=120) as response, open(path, 'wb') as out:
        while True:
            chunk = response.read(1 << 20)
            if not chunk:
                break
            out.write(chunk)


def process(record):
    target = os.path.join(DATA, record + '.npz')
    if os.path.exists(target):
        return 'cached'
    with tempfile.TemporaryDirectory() as tmp:
        signals = os.path.join(tmp, 'signals.mat')
        labels = os.path.join(tmp, 'labels.mat')
        download(f'{BASE}/{record}/{record}.mat', signals)
        download(f'{BASE}/{record}/{record}-arousal.mat', labels)

        # WFDB-style MATLAB v4 file: 24-byte header, then int16 samples, 13 channels per sample.
        raw = np.fromfile(signals, dtype='<i2', offset=24).reshape(-1, 13)
        breathing = {
            name: resample_poly(raw[:, index].astype(np.float32), 1, FS // OUT_FS).astype(np.float32)
            for name, index in CHANNELS.items()
        }

        with h5py.File(labels, 'r') as h5:
            group = h5['data']['sleep_stages']
            n = raw.shape[0]
            epochs = n // (FS * EPOCH_S)
            mid = np.arange(epochs) * FS * EPOCH_S + FS * EPOCH_S // 2
            stage = np.full(epochs, -1, dtype=np.int8)  # -1 = unscored
            for name, value in STAGES.items():
                flags = np.asarray(group[name]).reshape(-1)
                stage[flags[mid] > 0] = value

    np.savez_compressed(target, stage=stage, fs=OUT_FS, **breathing)
    return f'{epochs} epochs, stages {np.bincount(stage[stage >= 0], minlength=4).tolist()}'


def main():
    count = int(sys.argv[1]) if len(sys.argv) > 1 else 100
    os.makedirs(DATA, exist_ok=True)
    with open(os.path.join(HERE, 'records.txt')) as fh:
        records = [line.strip() for line in fh if line.strip()]
    # Evenly spaced through the list, so every recording batch in the dataset is represented.
    chosen = [records[i] for i in np.linspace(0, len(records) - 1, count).astype(int)]
    for number, record in enumerate(chosen, 1):
        started = time.time()
        try:
            result = process(record)
        except Exception as error:  # one bad night must not stop the run
            result = f'FAILED {type(error).__name__}: {error}'
        print(f'[{number}/{count}] {record}: {result} ({time.time() - started:.0f}s)', flush=True)


if __name__ == '__main__':
    main()
