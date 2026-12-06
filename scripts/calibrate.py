"""
Rebuilds calibration.json: the mapping from a CrUX rank bucket to an
estimated number of monthly visits.

Ground truth comes from the US Digital Analytics Program (analytics.usa.gov),
which publishes real 30-day visit counts for ~3,000 government hostnames.
Each hostname is matched to its CrUX rank bucket. The estimate for a bucket
is the median of its matched sites; buckets with few samples are pulled
towards a log-log line fitted through those medians:

    log10(visits) = a + b * log10(bucket_mid_rank)

The uncertainty range is the central 68% of real sites around their bucket
median (16th to 84th percentile).

Below the top 1M, ranks come from the huntsight-data shards (top 5M, 10M and
50M). Those buckets have hundreds of samples each, so their estimate and range
are taken directly from the observed sites.

Usage:
    python calibrate.py               # downloads the inputs
    python calibrate.py --dap FILE --crux FILE

Standard library only.
"""

import argparse
import gzip
import hashlib
import io
import json
import math
import statistics
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from pathlib import Path

DAP_URL = "https://analytics.usa.gov/data/live/all-domains-30-days.json"
CRUX_URL = "https://raw.githubusercontent.com/zakird/crux-top-lists/main/data/global/current.csv.gz"
SHARD_URL = "https://raw.githubusercontent.com/k0now/huntsight-data/data/shards/{}.gz"

# Upper bound of each bucket -> lower bound (exclusive).
BUCKETS = {
    1000: 0,
    5000: 1000,
    10000: 5000,
    50000: 10000,
    100000: 50000,
    500000: 100000,
    1000000: 500000,
}
DEEP = {5: 5000000, 10: 10000000, 50: 50000000}

OUT = Path(__file__).resolve().parent.parent / "src" / "calibration.json"


def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": "huntsight-calibration"})
    with urllib.request.urlopen(req, timeout=120) as r:
        return r.read()


def strip_host(host):
    host = host.strip().lower()
    return host[4:] if host.startswith("www.") else host


def load_dap(raw):
    visits = {}
    for row in json.loads(raw)["data"]:
        host = strip_host(row["domain"])
        visits[host] = visits.get(host, 0) + int(row["visits"])
    return visits


def load_crux(raw):
    ranks = {}
    with gzip.open(io.BytesIO(raw), "rt") as f:
        next(f)
        for line in f:
            origin, bucket = line.strip().rsplit(",", 1)
            host = strip_host(origin.split("://", 1)[1])
            b = int(bucket)
            if b < ranks.get(host, 10**9):
                ranks[host] = b
    return ranks


def load_deep(hosts):
    """Deep CrUX bucket of each host, from the shards that contain them."""
    shards = {}
    for h in hosts:
        shards.setdefault(hashlib.sha256(h.encode()).hexdigest()[:3], []).append(h)

    def get(shard):
        text = gzip.decompress(fetch(SHARD_URL.format(shard))).decode()
        ranks = dict(line.split(",") for line in text.split("\n")[1:] if line)
        return {h: DEEP[int(ranks[h])] for h in shards[shard] if h in ranks}

    out = {}
    with ThreadPoolExecutor(16) as ex:
        for found in ex.map(get, shards):
            out.update(found)
    return out


def percentile(values, q):
    return values[min(len(values) - 1, int(len(values) * q))]


def mid_rank(bucket):
    return (BUCKETS[bucket] + bucket) / 2


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dap", help="local copy of all-domains-30-days.json")
    ap.add_argument("--crux", help="local copy of a CrUX top list (.csv.gz)")
    args = ap.parse_args()

    dap = load_dap(Path(args.dap).read_bytes() if args.dap else fetch(DAP_URL))
    crux = load_crux(Path(args.crux).read_bytes() if args.crux else fetch(CRUX_URL))

    points = [(crux[h], v) for h, v in dap.items() if h in crux and v > 0]
    groups = {b: [math.log10(v) for bb, v in points if bb == b] for b in BUCKETS}
    groups = {b: g for b, g in groups.items() if g}

    # Line through the per-bucket medians, weighted by sample count.
    xs = {b: math.log10(mid_rank(b)) for b in groups}
    med = {b: statistics.median(g) for b, g in groups.items()}
    w = {b: len(g) for b, g in groups.items()}
    sw = sum(w.values())
    mx = sum(w[b] * xs[b] for b in groups) / sw
    my = sum(w[b] * med[b] for b in groups) / sw
    slope = sum(w[b] * (xs[b] - mx) * (med[b] - my) for b in groups) / sum(w[b] * (xs[b] - mx) ** 2 for b in groups)
    intercept = my - slope * mx

    # Buckets with few samples are pulled towards the line.
    SHRINK = 20
    est_log = {}
    for b in BUCKETS:
        line = intercept + slope * math.log10(mid_rank(b))
        n = w.get(b, 0)
        est_log[b] = (n * med[b] + SHRINK * line) / (n + SHRINK) if n else line
    # Keep estimates strictly decreasing with rank.
    prev = math.inf
    for b in BUCKETS:
        est_log[b] = min(est_log[b], prev - 0.01)
        prev = est_log[b]

    # Spread of real sites around their bucket median: the 16th..84th
    # percentile of residuals (the central 68%, robust to outliers).
    resid = sorted(y - med[b] for b, g in groups.items() for y in g)
    lo_q = resid[int(len(resid) * 0.16)]
    hi_q = resid[int(len(resid) * 0.84)]

    buckets = {}
    deep = load_deep([h for h in dap if h not in crux])
    for b in DEEP.values():
        observed = sorted(v for h, v in dap.items() if deep.get(h) == b and v > 0)
        buckets[str(b)] = {
            "visits": round(percentile(observed, 0.5), -2),
            "low": round(percentile(observed, 0.16), -2),
            "high": round(percentile(observed, 0.84), -2),
            "samples": len(observed),
            "observedMedian": percentile(observed, 0.5),
        }
    for b in BUCKETS:
        observed = sorted(v for bb, v in points if bb == b)
        est = 10 ** est_log[b]
        buckets[str(b)] = {
            "visits": round(est, -2),
            "low": round(est * 10 ** lo_q, -2),
            "high": round(est * 10 ** hi_q, -2),
            "samples": len(observed),
            "observedMedian": observed[len(observed) // 2] if observed else None,
        }

    result = {
        "generated": date.today().isoformat(),
        "source": "analytics.usa.gov (30-day visits) x CrUX",
        "samples": len(points) + sum(buckets[str(b)]["samples"] for b in DEEP.values()),
        "model": {"intercept": round(intercept, 4), "slope": round(slope, 4), "range68": [round(lo_q, 4), round(hi_q, 4)]},
        "buckets": dict(sorted(buckets.items(), key=lambda kv: int(kv[0]))),
    }
    OUT.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")

    buckets = result["buckets"]
    print(f"{len(points)} matched hosts, central 68% spans {lo_q:+.2f} to {hi_q:+.2f} dex")
    for b, e in buckets.items():
        print(f"  top {int(b):>9,}  est {e['visits']:>13,.0f}  "
              f"range {e['low']:>12,.0f} - {e['high']:>13,.0f}  "
              f"n={e['samples']:<4} observed median {e['observedMedian'] or 0:>12,}")


if __name__ == "__main__":
    main()
