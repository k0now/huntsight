# Privacy policy

Huntsight does not collect, store or send any personal data. There are no
accounts, analytics or tracking.

## What the extension downloads

Public ranking and program lists, stored in your browser:

- `raw.githubusercontent.com`: CrUX rankings and bug bounty program lists
- `tranco-list.eu`: the Tranco top sites list

These requests contain nothing about you or the sites you visit.

## What happens when you open the popup

- The address of the current tab is looked up in the local lists. It is not
  sent anywhere.
- If the site is not in the local top 1M, the extension downloads one shard of
  the full ranking from `raw.githubusercontent.com`. The shard is chosen by the
  first 3 characters of the SHA-256 hash of the site name and contains about
  4,000 sites, so the request does not reveal which site you are looking at.
- The extension requests a few public files from the site you are on, such as
  `/.well-known/security.txt` and common disclosure policy pages (about 13
  GET requests, sent without cookies). Results are kept in memory for 6 hours.

## Storage

The lists and settings stay in your browser's extension storage. Removing the
extension deletes them.

## Contact

Questions or issues: https://github.com/k0now/huntsight/issues
