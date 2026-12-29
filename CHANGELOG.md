# Changelog

## 0.29.3 (2026-12-29)

### Fixed
- **The digital release pill showed "Invalid Date" on a movie's first view.** The details endpoint
  returns the inline digital release as an object `{ date, kind, region }`, but the info column
  treated it as a date string when the movie had no stored row yet — `[object Object]T00:00:00`
  formatted as "Invalid Date". Reopening worked only because the first view hydrates the date into
  the database. It now reads the object's date, kind and region correctly, and a malformed stored
  date hides the pill rather than printing "Invalid Date".

## 0.29.2 (2026-12-16)

### Fixed
- **Collection requests handle failures and partial sends properly.** Previously a title whose
  send to Radarr failed was still counted as requested, the error was never shown, the cards kept
  their old badges, and a title rejected by Radarr with `409 UNIQUE constraint failed:
  MovieMetadata.TmdbId` stayed failed until the half-hourly retry job.
  - A transient Radarr 409 on add now adopts the movie if it landed and otherwise retries the add
    once immediately, instead of waiting for the retry job.
  - The collection response separates `requested`, `failed` and `skipped`; the collection panel
    refreshes each card's status right after the request and shows a warning for failures and for
    a daily quota cut-off. Errors from the request itself are surfaced in a toast instead of only
    the console.
  - Collection requests now count against the per-user daily quota and write a request log entry
    per title.
  - The "Collection in progress" button no longer shows a spinner that could look stuck, and the
    request button stays disabled until the collection's statuses have loaded.
- **`TMDB_API_TOKEN` accepts either TMDB credential style.** A 32-character v3 API key is sent as
  `api_key`, and a v4 read access token continues to be sent as a bearer token. Configuring a v3
  key as a bearer token previously failed with 401.

## 0.29.1 (2026-12-15)

### Fixed
- **Cold search is fast again.** A first-time search fanned out far more TMDB requests than TMDB
  accepts at once: three search pages, up to ten movie-collection lookups, a full filmography
  lookup for every person hit, and up to twenty background detail fetches for NSFW flagging.
  Past roughly eight concurrent requests TMDB queues calls into multi-second waves, so the search
  response waited on the slowest lookup (often 5–16 seconds) and the next query queued behind
  the background hydration.
  - The search pages are awaited with a bounded budget (4 s); if one stalls, the pages that
    arrived are used instead of failing the whole search.
  - Optional enrichment (collection grouping and person filmographies) shares a 1.2 s budget
    after the search pages: whichever lookups finish in time are included, the rest are skipped.
  - Only the first two surfaced people get a filmography lookup, and collection lookups are
    capped at six, keeping the chase under TMDB's burst limit.
  - Background NSFW hydration now runs through a serial, deduplicated queue (one TMDB lookup at
    a time) instead of firing up to twenty parallel detail requests per search.
  - Search pages use a 4 s timeout and are not retried, so a stalled page costs seconds rather
    than the previous 10 s timeout plus retry.

## 0.29.0 (2026-12-15)

### New
- **Admin → Health now shows Radarr, Sonarr and Prowlarr health.** Each configured app lists its
  version, whether it is answering, and its own warnings and errors (updates, indexers, failed
  import lists) with a link through to the app. The check is lightweight and cached briefly so
  opening the page doesn't trigger the heavier *arr overview calls.
- **List failures are surfaced in the Lists panel.** List-related Radarr/Sonarr health warnings
  appear above the import-list table, and each enabled list has a **Disable in Radarr/Sonarr**
  action. Switching a list off in the app clears its health warning while the list stays in
  LeMedia's own syncing if it is mirrored there; the list can be re-enabled in the app later.

### Fixed
- **IMDb list errors now explain upstream failures.** A 404 on an IMDb chart no longer claims the
  list might be private — it says Radarr's list service (`api.radarr.video`) is failing on its
  chart endpoints, and suggests an MDBList mirror. Per-list URLs still mention that the list may
  be private, and auth/server failures name the HTTP status. Every variant points at an MDBList
  mirror as the workaround.

## 0.28.0 (2026-12-15)

### New
- **Pocket ID and Authentik sign-in are now first-class providers.** The single generic OIDC
  provider is replaced by two branded ones under Admin → Authentication, each with its own
  settings row, button, logo and callback URL:
  - **Pocket ID** — issuer placeholder for the instance root, default scopes `openid email profile`.
  - **Authentik** — issuer placeholder for the application provider URL, default scopes
    `openid email profile groups` so admin group sync works out of the box.
  Both keep all the shared options (button label, scopes, allow signup, groups claim,
  admin group, one-click redirect) and can be enabled side by side. Any standards-compliant
  provider still works under either preset.
- Official marks are bundled for both providers and shown on the login page, in the admin list
  and in Account → Linked accounts.

### Changed
- **Existing generic OIDC configuration is migrated to Pocket ID.** The upgrade renames the
  stored provider settings row and any linked accounts from `oidc` to `pocketid`, so the issuer,
  client ID/secret and enabled flag carry over. Update the redirect URI in your provider to
  `<site URL>/api/auth/pocketid/callback` (Authentik: `/api/auth/authentik/callback`).

## 0.27.0 (2026-12-13)

### New
- **Sign in with any OpenID Connect provider.** Admin → Authentication now has a single global
  **Single sign-on (OIDC)** provider: give it an issuer URL and a client, and the endpoints come
  from the provider's discovery document. Authentik, PocketID, Keycloak, Authelia, Zitadel and any
  other standards-compliant provider work without code changes. The authorization-code flow uses
  PKCE, and the ID token is verified against the provider's JWKS (`RS*`, `PS*`, `ES*`) with issuer,
  audience, expiry and nonce checks.
- **Admin group sync.** Optionally name a group claim and an admin group: members become admins on
  sign-in and are demoted when they leave it. The last remaining admin is never demoted, and a
  provider that stops sending the claim leaves roles untouched rather than stripping them.
- **One-click SSO.** The provider can send visitors straight to the identity provider from the login
  page. `/login?local=1` still reaches the password form and any other sign-in method.
- **Account linking.** OIDC identities link to existing accounts by email or from Account →
  Linked accounts, the same as the other providers. New accounts are created only when "Allow new
  account creation" is on.
- The button label, scopes and callback URL are configurable in the admin form; the callback URL is
  shown for copying into the provider.

## 0.26.1 (2026-12-09)

### Fixed
- **The "Coming to digital" row reaches existing homepages.** It was only in the built-in default
  layout, so instances that had already saved a layout never showed it. It is now merged into
  stored layouts like the other built-in rows (and can be reordered or switched off in
  Admin → Homepage).

## 0.26.0 (2026-12-09)

### New
- **Release region is a setting.** Admin → Features → Release region picks the country used for
  digital release dates and "where to watch". `RELEASE_REGION` still works as the fallback, and the
  value is exposed through `/api/app/features`.
- **Digital dates are visible everywhere.** Movie cards show a small calendar badge for an upcoming
  digital date, and a **Coming to digital** row on the homepage lists dated titles that are
  requested or in the library, soonest first.
- **Request history and retry.** Each request card has a history panel (requested → approved →
  sent → available, with times) and failed requests can be retried from there without waiting for
  the scheduler.
- **Daily request limits.** Admin → Features sets how many requests a non-admin may make per 24
  hours (0 = unlimited, admins exempt). The requests page shows "N of M left today" and the API
  refuses over-quota requests with a clear message.
- **Notify me, without requesting.** A follow button on any title subscribes you to its availability
  and digital-date notifications; no request is created and it is per user.
- **Episode-level Zurg inventory.** Expanding a season in the Zurg inventory lists the episode
  numbers Zurg holds and how many are missing from Sonarr, with the add-season action inline.
- **Deletion log.** Removing a title from Zurg or the *arrs is recorded (who, what, which scope) and
  shown in Admin → Health → Recent deletions.
- **One health page.** Admin → Health collects digital-date coverage, background jobs with a
  *Run now* button, list totals, the Zurg DAV response time and recent deletions.
- **Instant library updates.** A new authenticated `POST /api/webhooks/library` triggers a
  debounced library scan, so a media server or zurg mount change is reflected immediately instead of
  on the next 30-minute poll.

### Fixed
- `getReleaseRegion` now reads the setting (cached for five minutes) instead of only the environment
  variable, so changing the country takes effect without a restart.
- Typecheck fixes in the media-server catalogue import (SQLite does not support `skipDuplicates`),
  the Zurg watcher's TVDB field, folder-rule validation and the exclusion lookup.

## 0.25.0 (2026-12-08)

### Fixed
- **The digital-date backfill could stall.** Rows TMDB could not date were never written, so their
  `updatedAt` never moved and the same rows were re-checked on every run, leaving the rest of the
  library untouched. A `digitalReleaseCheckedAt` stamp now records the attempt, the queue is ordered
  by it, and unknowns wait 30 days before a retry. Each run processes 300 titles with requested
  ones first, so a large library keeps progressing.
- **The calendar and the title page now agree.** The calendar preferred Radarr's `digitalRelease`
  (often empty, sometimes a day off) while the title page used the locally stored TMDB date; the
  local date now wins in both.
- **Physical dates are no longer presented as digital.** When TMDB has no type-4 entry, the type-5
  fallback is stored with `digitalReleaseKind = physical` and labelled **Physical release**.
- The region is recorded (`digitalReleaseRegion`) and the date is labelled with the country code
  when the instance's release region had no entry and a fallback country was used.
- A corrected date re-arms **both** notifications (discovery was not reset before), and the
  release-day catch-up window is 7 days instead of 2.

### New
- **Digital-date notifications cover library titles, not just requests.** A movie held in Radarr
  (or requested) alerts on the date being found and on release day; admins are included as
  recipients so titles nobody requested still reach the owner. Push/in-app copy says when the
  title is already in your library, and the date carries the region when it is a fallback.
- `/api/app/features` exposes `releaseRegion` so the UI can label region fallbacks.

## 0.24.6 (2026-11-20)

### Fixed
- **Lists can be deleted while a sync is running.** Deleting a subscription was refused whenever a
  list import or sync was in flight — which, with a 15-minute sync cycle, is most of the time and
  exactly when someone clearing out paused lists tries. The job reads its own snapshot and the
  failure path now uses `updateMany`, so a row that disappears mid-run is simply skipped.
- The Remove action is on each subscription row (no need to expand it first), and there is a
  **Remove paused lists (N)** button when more than one list is switched off.

## 0.24.5 (2026-11-20)

### Fixed
- **Playback links survive a file zurg has not probed yet.** New Usenet releases expose a signed
  stream path but no `media_info`; the file summary returned null, so the play endpoint produced
  no stream URL even though the file was playable. The summary now falls back to the entry's
  signed path (and size), with codec details omitted until zurg probes it.

## 0.24.4 (2026-11-19)

### Fixed
- **"0 in Sonarr" no longer reads as "partly in Sonarr".** A season Sonarr has with no files is
  labelled **nothing in Sonarr**; a season Sonarr lacks entirely is **not in Sonarr**; only a
  season with some but not all of Zurg's episodes is **partly in Sonarr**. The add action now
  includes "nothing in Sonarr" seasons too.

### New
- **Remove a season from Sonarr** from the Zurg inventory: unmonitors the season and deletes its
  downloaded episode files (Zurg's copy is untouched), behind a confirmation. Useful when Zurg
  has a season Sonarr picked up but you do not want it there.

## 0.24.3 (2026-11-19)

### Fixed
- **Season folders Zurg lists but leaves empty are shown, not hidden.** A series can have season
  folders in Zurg with no files inside them; the inventory now lists those seasons as **no files
  listed** instead of reporting nothing at all.
- **Seasons Sonarr does not have at all are offered for adding even when Zurg lists no files for
  them.** Marking them monitored is what lets an acquisition source pick them up — including zurg's
  own *arr fetch, which reads missing items from Sonarr/Radarr. Seasons Sonarr has only partly are
  added when Zurg shows files it is missing.

## 0.24.2 (2026-11-19)

### Fixed
- **Deleting from Zurg no longer stops at an empty placeholder folder.** A title can exist as an
  empty `tv/<Show>` folder while its release sits unsorted at the mount root or under `__all__`.
  The delete now removes every folder that represents the title, not just the recorded one — which
  is what removes the release from the debrid account.
- Zurg answers `DELETE` with 204 even for a path that does not exist, so each candidate is checked
  with a depth-0 `PROPFIND` first. A delete that had nothing to remove now reports that honestly
  instead of claiming success.

## 0.24.1 (2026-11-19)

### Fixed
- **Zurg inventory also reads `__all__`.** Season packs whose `tv/<Show>` folder is empty (or that
  were never sorted there) live as release-named folders under `__magic__/__all__`; the inventory
  now matches those by release name and counts their seasons and episodes.
- When Zurg knows the show folder but exposes **no files** in it, the series page says so instead
  of showing nothing — that is Zurg not having indexed the release, not LeMedia missing it.

## 0.24.0 (2026-11-19)

### New
- **Per-season view of Zurg's library on a series page.** Zurg's `__magic__/tv/<Show>/Season NN`
  folders are read on demand (cached six hours) and shown beside Sonarr's counts: how many
  episodes each season has in Zurg, how many Sonarr has, and whether the season is missing or
  partly there. **Add the missing seasons to Sonarr** requests exactly those seasons.
- This is the episode-level answer a series-level "is it in Sonarr?" check could never give —
  a show can exist in Sonarr while Zurg holds seasons Sonarr never imported.

### Fixed
- **A Zurg scan no longer rewrites what the *arrs report.** For a title Radarr/Sonarr also know,
  the scan now records only Zurg's path and its own date (`zurgAddedAt`); it leaves `availableAt`
  and the availability category alone. Previously it overwrote them with Zurg's folder date, which
  made the Zurg source look as though it owned titles the *arrs added.
- Consequently, turning **Recently added from Zurg** off returns the row to exactly what the
  *arrs reported: titles only Zurg knows disappear, titles the *arrs list stay.

## 0.23.1 (2026-11-19)

### Fixed
- **The "Found in Zurg" badge only appeared on titles missing from Radarr/Sonarr.** It now marks
  anything present in Zurg's library, which is what it says — a title in both is still found in
  Zurg. The "not in Radarr or Sonarr" prompt and the add action still key on the *arr ids being
  absent, and switching the Zurg source off hides only the rows that Zurg alone knows about.
- Folder names are matched against existing rows with a normalised title, so Zurg's
  `Power Book II - Ghost` now lines up with TMDB's `Power Book II: Ghost` instead of creating a
  second row that never carried the badge.
- The delete dialog offers **Delete from Zurg** alongside the Radarr/Sonarr option when both hold
  the title, instead of hiding the Zurg one whenever an *arr row existed.

## 0.23.0 (2026-11-19)

### New
- **Zurg-sourced titles are labelled and switch off cleanly.** A row discovered by the Zurg
  recently-added scan is marked `source: zurg`; cards carry a small **Zurg** badge, and with the
  toggle off those rows leave Recently Added immediately (the scan stops *and* the listing hides
  them — turning it back on restores them).
- **"Found in Zurg — not in Radarr or Sonarr"** on a Zurg-only title, with an admin **Add it to
  Radarr/Sonarr** action. Both appear only when Radarr/Sonarr are actually configured.
- **Deleting a Zurg title removes it from Zurg.** The delete dialog swaps the *arr checkbox for
  **Delete from Zurg**, which deletes the title's folder through Zurg's WebDAV mount so the
  release is removed from the debrid account. The WebDAV path recorded by the scan is used, with a
  folder-name lookup for older rows.

## 0.22.0 (2026-11-19)

### New
- **Recently added from Zurg** (opt-in, Admin → Features). Installations that do not run
  Radarr/Sonarr can now take "recently added" from Zurg's own WebDAV library: a background job
  (every 30 minutes, and only when the toggle is on) lists `__magic__/movies` and
  `__magic__/tv`, reads each folder's modified time as the date it landed, matches the folder name
  to TMDB, and records the title like any other addition. Existing rows are only ever refreshed —
  a newer date wins, and nothing is downgraded. Capped at 40 new TMDB lookups per run so a large
  library cannot stampede the API.
- The job is a no-op until the toggle is switched on; an *arr install keeps using webhooks and
  the normal sync as before.

## 0.21.0 (2026-11-19)

### New
- **Requests say where they went.** The confirmation now names the destination — "Sent to your
  DMM wanted list. zurg fetches it in the background — minutes to hours, longer for new releases."
  or "Request sent to Radarr/Sonarr" — and a pending request says so instead of implying it was
  dispatched. The same copy appears on the title page for a DMM-routed request, with the time it
  was added, replacing the Radarr-specific "still searching" note.
- **Request cards show a DMM chip** (`DMM · waiting for zurg`, then `DMM · fetched`) so the list
  no longer looks identical whether a request went to an *arr or to DMM.
- **Routing is visible.** The DMM service row carries a **Taking requests** badge when it owns new
  requests, and the DMM page has a row stating whether new requests go to DMM or to Radarr/Sonarr,
  with a link straight to Services.
- **rex → Library scan**: last scan time, a **Scan now** button, and the availability source
  (e.g. "decided by Radarr and Sonarr") with a warning when it is not this library — the reason a
  title already on disk can still look missing. The scan still also runs at startup and every
  30 minutes.

## 0.20.1 (2026-11-18)

### Fixed
- **"A new version is ready" when you were already on it.** The GitHub check compared a release tag
  (`v0.20.0`) with the running version (`0.20.0`) as raw strings, so it never matched: the Instance
  badge offered an update, and the stack-watch job pushed a notification — Apple included — even
  when the running build was the latest release, or ahead of it. Tags are normalised before
  comparing now, and only a strictly newer release counts, for LeMedia, Zurg and rex.

## 0.20.0 (2026-11-18)

### New
- **The DMM page shows the wanted list itself** — everything zurg is fetching, what it has already
  fetched, and the seasons still wanted for each show, with a search box and a per-row **Remove**.
  It is read through DMM's Radarr/Sonarr-compatible API rather than the sponsor endpoint, because
  reading the sponsor list marks it as polled by zurg and would hide a stalled zurg.
- **Removing a title from the wanted list happens automatically** when its last active request is
  declined or deleted, or the title is deleted from LeMedia. A title someone is still waiting on
  stays wanted, and anything zurg already fetched is untouched.

## 0.19.0 (2026-11-18)

### New
- **The DMM page now lists Radarr and Sonarr backups.** Sort by newest, oldest or largest, filter
  by app, and press **Import** on a row: the server pulls that archive from the *arr itself and
  forwards only the database inside it to DMM, so no download-and-re-upload dance. **Back up now**
  starts one in the *arr for installs that have none (Sonarr often has zero).
- **Recent imports** records every import — app, archive, added / already-wanted counts, whether it
  came from a backup, an upload or the scheduler.
- **What zurg has fetched** shows zurg's own report of DMM jobs (fetched, retrying, recent titles).
  It deliberately does not read DMM's wanted list, because reading that list marks it as polled by
  zurg and would make zurg look healthier than it is.
- **Scheduled import** (off by default): once a day, import each app's newest backup. A backup
  already imported is skipped, so the job never re-sends the same archive.
- Links to DMM's wanted list, its settings and Gatekeeper, plus the hourly import budget, all on
  the same page.

## 0.18.0 (2026-11-18)

### New
- **DMM has its own page under Admin → Media.** The wanted-list import lives there instead of
  inside Radarr & Sonarr, matching how Zurg and rex are laid out.

### Changed
- **Service pages only appear when the service is configured.** Zurg, rex, Prowlarr, DMM and
  Radarr & Sonarr drop out of the admin sidebar (and its search) on installs that do not have
  them, instead of leading to an empty or unreachable page. DMM counts as configured once a
  sponsor key is saved; rex still works through its Plex-service setup.
- Every loading indicator uses the same red ring as the full-page loader. Previously the page
  loader span red while section and list loaders used a grey icon, with a couple of red ones mixed
  in.

## 0.17.0 (2026-11-18)

### New
- **Admin → Radarr & Sonarr → DMM wanted list.** Hand LeMedia a Radarr or Sonarr backup zip and
  everything the *arr is still looking for lands on your DMM wanted list for zurg to fetch:
  monitored films without a file, and the missing seasons of monitored shows. The server takes the
  *arr database out of the archive and forwards only that member to DMM, so the rest of the backup
  (including the *arr API key) never leaves the box. DMM's own counts come back — added, already
  wanted, no IMDb id, not released yet, over the list cap — plus the Sonarr seasons that have
  nothing aired on TMDB and therefore will not be fetched.
- The card only works for an active DMM sponsorship: the key is exchanged for a signed sponsor
  token first, and DMM refuses a lapsed key. Imports are capped at DMM's 10 per hour.

### Changed
- The tagline now describes what the app is for: "Your media setup, for you and yours." on the
  login screen, and a requester-for-family-and-friends description in the page metadata and PWA
  manifest.
- The Debrid Media Manager service shows DMM's own icon instead of a "DMM" placeholder tile.

### Fixed
- Nothing this release.

## 0.16.0 (2026-11-17)

### New
- **Link a title to the Sonarr series it really is.** TMDB and TVDB sometimes disagree about a
  show — a revival can be a separate TMDB title while TVDB keeps one series — so Sonarr's TMDB
  lookup returns nothing and every request for the newer entry fails. An admin now gets **Link to
  Sonarr** on a TV title page: search Sonarr, pick the series, and the stored TVDB id drives
  dispatch, the season explorer (TVDB numbering) and sync. The link can be removed from the same
  dialog.
- The picker flags the TMDB mismatch explicitly instead of hiding it, and marks series already in
  the library. Sync keeps honouring the link when Sonarr reports the sibling TMDB id, so a linked
  title still turns AVAILABLE instead of staying "missing".

### Fixed
- "Cannot resolve … check the service metadata lookup" now says what actually happened: no series
  for that TMDB id (with the link action named), a lookup that failed (with its HTTP status), or a
  stored identity that disagrees with the service. It still never echoes upstream errors, which
  may carry the instance API key.

## 0.15.0 (2026-11-17)

### New
- **Report an issue** on any title page: pick what is wrong (playback, wrong file, audio,
  subtitles, something else) and describe it. The report lands in **Admin → Issues** for triage,
  with a bell notification for admins; marking it resolved (or reopening it) is one click. Nothing
  in the library is changed automatically.

### Fixed
- A title the media server already holds is now reported as "in your library" on its page, even
  when Radarr/Sonarr have no row for it. Previously the page offered Request and mentioned an
  import-list exclusion, then the request was refused as already owned.

## 0.14.0 (2026-11-16)

### New
- **Admin → Radarr & Sonarr → Exclusions** lists what each service refuses to add, with the
  title, year and TMDB/TVDB/IMDb ids. Search and filter by service, and remove an entry so the
  title can be requested normally. This is the manual counterpart to approving an excluded
  request.

## 0.13.1 (2026-11-16)

### Fixed
- An admin's own request for an excluded title no longer waits for approval — the admin is the
  approver, so it goes straight through and removes the exclusion. Normal users' requests are still
  held, and the "Excluded" badge now clears once a request is no longer pending.

## 0.13.0 (2026-11-16)

### New
- **Import-list exclusions are handled instead of failing.** When a requested title is on
  Sonarr's or Radarr's exclusions ("never add this again"), the request is still accepted but is
  always held for approval. The title page says why, the request card shows an **Excluded** badge,
  and approving removes the exclusion and adds the title. Without this the request was sent,
  rejected by the service, and nothing appeared in the library.

## 0.12.1 (2026-11-16)

### Fixed
- The desktop header put the admin, notifications and profile cluster **inside the search bar**:
  the search form is absolutely positioned, so the cluster was auto-placed into the middle grid
  column. Both sides are now pinned to their outer columns and the cluster sits at the far right.
- The quick-request "+" on posters is visible on desktop again. It was shown only while hovering
  (desktop) but always on touch, so the same card looked different between phone and computer.
  The rating pill moves aside when the button is present instead of sitting underneath it.
- No "+" on **upcoming**, processing or imported titles: those are already tracked, so offering a
  request suggested they had not been added. Only a missing title (or an available title with an
  untaken quality option) offers the button now.
- Clicking "+" now sends the request instead of navigating. A series requests the whole show; only
  an upgrade of something already available still opens the page, where the quality must be chosen.
- The tick that replaces "+" after a request is no longer hidden until hover.

## 0.12.0 (2026-11-15)

### New
- **Backup retention**: only the newest **5** saved backups are kept. Older archives are removed
  automatically after each overnight backup, on boot, and whenever the list is opened; the limit
  can be raised with `BACKUP_RETENTION` in `.env`. Admin → Backups shows the current limit.
- **Logs page**: routine "Job completed" lines are hidden behind a **Routine jobs** toggle (61% of
  this instance's log), repeated entries collapse into one row with a count and a time span, the
  category chips keep stable server-side counts instead of changing per page, levels show counts
  and include debug, and rows carry exact times with Today / Yesterday headings.

### Fixed
- The backup list endpoint now reports the retention limit alongside the files.

## 0.11.0 (2026-11-14)

### New
- **Debrid Media Manager (DMM)**: a service you can add with your sponsor key. When enabled it
  takes over new requests, lists and scheduled syncs — no Radarr or Sonarr required. Requests are
  validated against TMDB, IMDb and TVDB before they are sent, and seasons are merged with what is
  already wanted instead of replacing the list.
- **DMM completion**: Zurg's DMM jobs are matched back to titles through DMM's wanted list, so a
  fetched film becomes "available" and notifies its requesters. Season packs mark their season;
  single episodes never mark a whole season.
- **Optional Radarr/Sonarr mirror**: after a DMM fetch, add the title (unmonitored, no search) and
  rescan it, for setups where Zurg writes into the *arr's library folder.
- **Library import** for installs without Radarr/Sonarr: the media server's library becomes the
  catalogue, with Plex's own added dates, so the homepage and Recently Added reflect what you
  actually own. TMDB posters are filled in gradually, newest first.
- **Missing browse page**: "See all" on the Missing rows opens a sortable page (recently added,
  title, year, runtime, rating, missing episodes) with load-more.
- **REX updates**: a REX-only host helper with a one-line installer, manual and overnight updates,
  a post-update identity check and automatic rollback to the previous image.
- **Push notifications** are tracked per device: a replaced browser subscription is removed instead
  of delivering every alert twice, and Account → Notifications lists your devices so an old one can
  be deleted.
- Film and series pages: where to watch (with JustWatch credit), MDBList ratings, available vs aired
  episode counts, collection availability counts, an "available in your library" filter on actor
  pages, and "more like this from your library".
- Requesting a series from the top of its page requests the whole show, including seasons that were
  left unmonitored in Sonarr.
- Requests for a title already in your library are refused, even when there is no *arr row for it.

### Fixed
- Deleting a title returns you to the list you came from, with its sort intact, instead of the
  homepage. Dismissing the delete dialog no longer navigates at all.
- The Rating and Missing rows no longer ask Radarr for titles in Z–A order; they default to most
  recently added.
- Carousel posters for Missing rows were blank after the endpoint changed shape.
- A whole-series request no longer gets blocked by an older season-only request.
- Duplicate push subscriptions are pruned when a browser replaces its endpoint.

## 0.10.0 (2026-11-04)

Brings in the Oscarr 0.9.1 and 0.10 improvements (everything except the plugin changes).

### New
- Film and series pages: opening a title grows it out of the poster you tapped, with the homepage
  kept underneath so going back is instant and keeps your place. Softer backdrop fades.
- Series: seasons show as a grid of small posters; a season opens its episodes in a pop-up, ten at
  a time, with filters. Each season can be requested from the grid.
- Cast: round portraits, names and characters centred, rows can be dragged with a mouse. The round
  scroll arrows stay (mouse only, only when there is more to scroll).
- Episodes are numbered the way Sonarr numbers them. A one-off library sync runs after the update so
  existing requests pick up Sonarr's numbering.
- Shows are found in Sonarr by their TMDB id instead of by title, so titles that share a name no
  longer land on the wrong series.
- Routing rules open in a modal and can add Sonarr/Radarr tags (picked from the instance's own tags),
  alongside the folder, Sonarr type and instance.
- Request criteria (Admin, Criteria): your own extra choices when requesting, such as a language or an
  edition, usable as routing rule conditions.
- Requests page: requests for several seasons of the same show are grouped into one card that
  expands to show each season.

### Fixed
- Season requests send only the chosen seasons to Sonarr and start a search for each, instead of
  monitoring the whole show.
- Duplicate requests for the same season or quality are caught before reaching Sonarr/Radarr.
- Several request status fixes from upstream.
- A title Radarr/Sonarr still lists under the same TMDB id is no longer marked missing when the
  library sync refuses its match as an identity conflict.

### Other
- Zurg and rex: a Changelog button on their update row opens the recent releases with their notes,
  marking the one that is running and the newer ones.
- Docker scripts keep Unix line endings on Windows checkouts; `HOST` sets the listen address.
- Dependency security updates (follow-redirects, serialize-javascript).

### Database
- New columns `FolderRule.tagIds` and `MediaRequest.seasonNumbering`, new table `PostMigrationJob`.
  Migrations run automatically on start.

## Unreleased (2026-10-30)

### New
- Admin notifications (Admin → Notifications, per provider): a list added titles, an update is
  available for Sonarr, Radarr, Prowlarr, Zurg or rex (once per version), the result of an automatic
  update, and Zurg releases that newly broke. Telegram, Discord and email now show the details.
- The same three events reach admins' phones as push notifications (including the iOS home
  screen app), each with its own switch under Profile → Notifications → Server (admins).
- Automatic updates for Radarr, Sonarr and Prowlarr in an hour you choose (per app), through the
  host helper, skipped when the image isn't published or the app can't be updated from LeMedia.
- One-click roll back to the image that ran before the last update (pinned by tag or digest).

### Fixed
- Cast and recommendation rows: the scroll arrows were dark full-height strips that covered the
  first and last cards (always visible on phones). They are now round buttons, shown only on
  devices with a mouse and only when there is more to scroll; cast names can wrap to two lines, and
  the first cast photo lines up with the heading on phones.
- Lists use their real names (MDBList, Trakt and TMDB titles, readable labels for the rest) instead of
  the link ("MDBList user/list"); existing auto-named lists were renamed, names you chose are kept.
  "List added titles" notifications read "Added The Wrecker, from your Amazon Prime Movies list".
- Zurg duplicates: releases used by a different film or show (for example a S.W.A.T. pack shown
  under 9-1-1, or "It Was Always You" under "Always") are no longer grouped, and only groups with
  an unused copy of the same title count as duplicates.
- Saving the Open links no longer resets other Radarr & Sonarr settings.

## Unreleased (2026-10-29)

LeMedia becomes the control panel for the whole stack: list feeding, Radarr, Sonarr, Prowlarr,
Zurg and rex are now run from Admin, with optional host access for restarts and updates.

### New

**Lists** (Admin → Media → Lists)
- Add a list by link and preview it before anything is added: every title shows as New, In library
  or Blocked (with the reason). Supports Debrid Media Manager (shows, movies, browse and genre
  pages), Trakt (lists, watchlists, charts), MDBList (lists and search), TMDB (lists, charts,
  trending), IMDb (Top 250, popular, lists, watchlists, through Radarr's list service), Stremio
  Cinemeta, and WWE PPV / premium live events.
- Subscriptions: lists re-sync on a schedule (6 hours by default) with sync now, retry failed,
  pause, edit, history of what was added, and an optional "only titles new to the list" mode.
- Handmade lists: search TMDB, build your own list, then preview and subscribe to it.
- Optional content filters, each switchable for movies and TV: foreign language (with an allowed
  languages list), anime, kids, game shows, talk shows, reality, documentaries. Radarr/Sonarr
  exclusion lists and the LeMedia blacklist always apply, and filters are checked again against
  the Radarr/Sonarr record just before adding.
- Lists set up inside Radarr/Sonarr are shown and can be moved to LeMedia (their own unfiltered
  auto-add is switched off).
- WWE events: SmackDown Hotel catalogue matched conservatively to TMDB movies, with event-type
  rules and manual pins for events that need a match.
- MDBList and Trakt keys are stored encrypted.

**Radarr & Sonarr** (Admin → Media → Radarr & Sonarr)
- Overview per app: online state, version and branch, update available (from the app's own update
  feed, so develop/nightly channels are respected) with what's new, update and restart, library
  counts, health warnings and disk space.
- Queue (remove, or remove and blocklist), Activity (grabs, imports, failures), Wanted (search one
  or search all missing), and a live Console.

**Prowlarr** (Admin → Media → Prowlarr)
- Indexers with searches, grabs, failure rate and speed; enable/disable, priority, settings
  (secrets kept unless replaced), test one or test all.
- Apps it syncs to, with "sync indexers to apps", search/grab/RSS history, and a live Console.

**Host helper** (optional)
- Lets LeMedia restart and update containers and read their logs over SSH. LeMedia creates its own
  key; the key is locked to `tools/lemedia-host-helper`, which only manages the containers you
  allow. Compose files and images are read from Docker's own labels.
- One-line install from Admin → Radarr & Sonarr → Settings (one-hour link), or manual steps.
- Updates pin the exact LinuxServer image tag for the app's branch, back up the compose file first
  and restore it if the container doesn't come back healthy. Other images can still be restarted.

**Zurg**
- The Zurg page has tabs: Overview, Cleanup and Console.
- Update Zurg now, and optional automatic overnight updates when a newer build is published.
- Zurg Cleanup: swap oversized movie files for a smaller unused copy (background queue), remove
  unused duplicates, repair broken releases (paced, with pause/resume), and manage the trash.
  Nightly duplicate re-analysis.
- Placement-import guard: releases Zurg placed but Radarr/Sonarr never imported get a rescan every
  15 minutes (3 tries per title, never deletes anything).

**rex**
- Library sync progress (playable, waiting for Zurg's probe, rate and ETA, stall warning) from the
  rex host reporter, plus host stats and version.

**Other**
- GitHub connection for release feeds, and update checks for Zurg and rex.
- "Watch in" app links for Plex, Plezy and Infuse.
- Clickable request cards, avatar proxy, new LeMedia logo and icons.
- Turnstile now also gates "Continue with Google".

### Changed
- Admin redesigned for desktop; Zurg Cleanup moved inside the Zurg page (old links redirect).
- Plugins and the instance changelog were removed.
- The maintenance page answers 503 with no caching, and the app shows one calm "LeMedia is
  restarting" note instead of errors while it restarts.

### Fixed
- Third-party posters failing because the service worker caught every host.
- Pages crashing when the browser reports a POSIX-style locale (for example `en-US@posix`).
- Zurg repair queue stuck on "waiting for Zurg", and reclaimable space counted shared packs twice.

### Database
- New tables `ListSubscription` and `CustomList`, and `Integration` for stored integration settings.
  Migrations run automatically on start.
