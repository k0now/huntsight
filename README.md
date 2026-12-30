<p align="center">
  <img src="assets/logo.png" width="112" alt="Huntsight logo">
</p>

<h1 align="center">Huntsight</h1>

<p align="center">by k0n</p>

Browser extension (Chrome and Firefox) that estimates a site's monthly visits,
with a 12-month chart, and tells you if the site runs a bug bounty or VDP.
Click the icon on any page.

<img src="assets/screenshot.png" width="340" alt="Huntsight popup on hackerone.com">

Use case: before committing to a bug bounty program or VDP, check that its
targets actually have users. Real traffic means real impact, and a stronger
report.

No lookup limit, no account, no API key. The top 1M is stored locally; below
it, the extension downloads one anonymous shard of the ranking (see
[Privacy](#privacy)), so the sites you check are never sent anywhere.

## Install

Chrome: install it from the
[Chrome Web Store](https://chromewebstore.google.com/detail/huntsight/dcnklejliifladmkgdjbgggdbijflapj).

Chrome from source (110+):

1. Open `chrome://extensions` and enable Developer mode.
2. Click "Load unpacked" and select this folder.

Firefox (140+):

1. Open `about:debugging#/runtime/this-firefox`.
2. Click "Load Temporary Add-on" and select `manifest.json`.
3. If the popup asks for access to the download sites, allow it.

Temporary add-ons are removed when Firefox restarts. A permanent install needs
the extension signed through addons.mozilla.org.

Then open the popup. The first sync downloads about 115 MB, then updates run on
their own.

## How it works

The estimate comes from the site's [CrUX](https://developer.chrome.com/docs/crux)
popularity bucket (Google's monthly ranking of real Chrome traffic). Buckets are
converted to visits using real traffic figures from
[analytics.usa.gov](https://analytics.usa.gov): about 2,300 sites matched
against CrUX.

| CrUX bucket | Visits / month | Likely range |
|---|---|---|
| Top 1K | ~220M | 61M – 550M |
| Top 5K | ~40M | 11M – 98M |
| Top 10K | ~20M | 5.4M – 49M |
| Top 50K | ~4.2M | 1.1M – 10M |
| Top 100K | ~2.3M | 640K – 5.8M |
| Top 500K | ~490K | 135K – 1.2M |
| Top 1M | ~150K | 42K – 380K |
| Top 5M | ~25K | 8.3K – 85K |
| Top 10M | ~8.3K | 2.1K – 25K |
| Top 50M | ~4.1K | 2.1K – 12K |

Sites too small to be ranked by CrUX at all are likely under ~5K visits a
month.

The [Tranco](https://tranco-list.eu) rank is shown alongside for reference.

## Bug bounty check

- Public programs on HackerOne, Bugcrowd, Intigriti, YesWeHack and others,
  matched against their scope: in scope, out of scope, or other assets of the
  same domain. Self-hosted programs come from disclose.io.
- The site itself: links to a disclosure policy on the page, `security.txt`,
  and the 10 most common policy paths (`/disclosure`, `/vdp`, ...). That's
  about 13 small requests to the site, without cookies, cached for 6 hours.
- Google dorks for anything the lists miss.

Private programs aren't in any list, and lists go stale: always read the
program's scope before testing.

To rebuild the calibration: `python scripts/calibrate.py`

## Limits

- It's an estimate, usually within a factor of 2 to 3. Good for order of
  magnitude, not exact numbers.
- Below the top 1M there is no monthly history, only the latest month.
- The lowest ranges are capped by the calibration data, which only lists sites
  with at least ~2K visits.
- Top 1K to 10K buckets are based on few samples.

## Data sources

- CrUX top 1M via [zakird/crux-top-lists](https://github.com/zakird/crux-top-lists), monthly, and below the top 1M via [k0now/huntsight-data](https://github.com/k0now/huntsight-data). CrUX data © Google, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- [Tranco](https://tranco-list.eu) top 1M, weekly. Le Pochat et al., NDSS 2019.
- Programs, daily: [arkadiyt/bounty-targets-data](https://github.com/arkadiyt/bounty-targets-data), [disclose/diodb](https://github.com/disclose/diodb), [projectdiscovery/public-bugbounty-programs](https://github.com/projectdiscovery/public-bugbounty-programs).
- Calibration: US Digital Analytics Program, public domain.

## Privacy

No data is collected. For sites outside the top 1M, the extension downloads
the shard of the ranking that would contain the site: a file named after the
first 3 characters of the site's SHA-256 hash, shared by about 4,000 sites. The
site name itself is never sent. See [PRIVACY.md](PRIVACY.md).

## License

MIT
