---
summary: What becomes of a camera's pictures - stills (lit, grey, orientation, stamp, thinning, retention), timelapses and how their films are cut, encoded and captioned, a camera that moves between places, deleting stills; read before changing any of it
updated: 2026-12-30
source: moved out of terp-cam.md on 2026-12-30; Chris on a film of every phase, kept up to date (2026-12-25); the films of the weeks a grow began, ended or moved in (Chris, 2026-12-24); the quality of new and repacked films, measured with VMAF against a real grow day's stills (Chris, 2026-12-09, #259); films that did not play on Windows, and a start that must not read every film from the store (Chris, 2026-12-08/09, #259); films that did not play on Apple devices (bug report, 2026-12-07; the cause read with AVFoundation on a real film); the picture of a place now is its newest, lamp on or off (Chris, 2026-11-30); deleting stills - Chris's decisions, the concept and the page agreed with him (2026-11-27); the OSD switch and orientation tried on the development fridge's Terp Cam, the caption without a second time and the portrait card (Chris, 2026-11-26); a film's day from the grow's origin (the redesign session's fix round of 2026-11-16); one picture time for a silent place (the redesign session's fix round of 2026-11-15); a film's caption by the nearest line and measured widths, a film of too few pictures refused at the request, the rest of today filmed from the camera page, a public card drawn over its newest picture (the fourth whole-app walk's fix round, 2026-11-14); a stream test's details, the film's caption, curve and type by the frame, the dark film's refusal worded (the third whole-app walk's fix round, 2026-11-14); a claimed controller's Terp Cam made at the claim, a film of the dark refused at the request, a late device said once on the camera page, the overlay's curve under its readings (the redesign session's fix round of 2026-11-14); camera orientation and the display stamp (Chris, 2026-09-29, PR #132); Chris (decisions, PR reviews 2026-08..10; the reset on a camera report 2026-11-25); PRs #10-#140 and their sessions; commits since 2026-01; codebase cleanup (2026-10-08); checked against the code 2026-10-08
paths:
  - server/src/modules/v1/camera/**
  - server/src/common/v1/camera-placements.ts
  - webapp/src/screens/camera/**
---
# Stills and films

What happens to a camera's picture once it is stored. How it is captured - pairing, relay, RTSP, polling - is in
[terp-cam.md](terp-cam.md), storage in [data.md](data.md).

## Stills (`media`, kind `still`; storage in [data.md](data.md))
- `lit`: the controller's light output at capture time, else `false` for a picture too dark to show anything (mean
  luma under 24), else null, which counts as lit. Pictures meant to show plants (the diary's days and grow cards)
  query `lit != false`; a day takes the lit still nearest midday (`diary/diary-pictures.ts`). The picture that shows
  a place now - Start, the place cards (`home.latestStill`) and the camera page - is the newest still, lamp on or
  off (Chris, 2026-11-30): standing in the newest lit one left a fridge drying, its lamp off for weeks, on a picture
  from before it, which read as a camera that had stopped. The answers still carry the lit one - the overview's
  `litStill`, and `lightOff` on `home.latestStill` for the newest - which no screen uses yet; they stay for a planned
  use (Chris, 2026-11-30). A place that is silent shows the last picture there is,
  dated by its capture as Steuerung dates it, so one picture carries one time (`Picture`, `screens/start/Picture.tsx`).
- `monochrome` (since 2026-10-08, server-side only): whether the still came out grey - the camera's night (IR) mode,
  or a black tent - measured once when stored (`monochromeOf`, `still-light.ts`: channels under 4 of 255 apart on a
  192-pixel copy; night stills measure 0, day stills 20-53 on the development cameras); null for an unreadable
  picture, absent on older stills, both unknown, never backfilled. A smart plug without a schedule takes its VPD's
  day and night from it: the newest measured still of any camera in its space speaks for its camera for ten
  intervals plus the gap thinning has left by its age (`StillDaylightService`; Chris, 2026-10-08,
  [ADR 0006](../adr/0006-day-and-night-by-the-device-clock.md)).
- Orientation (`cameras.orientation`: mirrored left-right and/or top-bottom first, then 0/90/180/270 deg clockwise)
  is applied as ffmpeg filters while the still is encoded - the RTSP grab and the keyframe decode alike - so a turned
  picture costs no second JPEG generation (`orientation.ts`). Each still stores the orientation it was taken with in
  `media.orientation`; null (rows from before) means as delivered.
- The app stamps the capture instant on the camera page and on Start's picture (`StillStamp`), in the account's
  zone. A camera paired before PR #132 still burns in its own local time, which may disagree with it: the account's
  zone (Me > Appearance) is the one to trust. The stamp is the picture's time there: the caption beside it says only
  what makes the picture not the newest ("letztes Bild von …"), never a plain "Bild von
  18:17" or "Canopy cam · 18:17" a second time (Chris, 2026-11-26). It keeps to the picture's own corner where the
  picture is fitted whole between bands (`useStillRatio`, the frame a size container), and wraps the time under the
  date on a picture too narrow for one line. Start's card shows a portrait picture whole between bands rather than
  cut to its middle (Chris, 2026-11-26).
- Thinning, once a day after the films: older than 1 day one per minute, 7 days one per 5 min, 30 days one per 15 min,
  90 days one per hour (`THINNING_TIERS`, `still-thinning.ts`). Stills the previous release still holds rows for are
  left alone until the release that drops `legacy_*`. Stills go after 3 years; cameras without Premium only earlier
  where the install switches that on.
- **A still a diary holds on to outlives all of that**: thinning and both sweeps spare every still a diary line
  names in `mediaIds` (the grow page makes a line of a day's picture) and every grow's `coverMediaId`
  (`MediaService.heldByDiaries`, read once per pass and only when a sweep has something to remove). A day's own
  picture needs no sparing from thinning - an hour's spacing always leaves a lit still near midday - but the sweeps
  take it with the rest, so a day older than a camera's retention has no picture.

## Timelapses (`timelapse.service.ts`)
- The builder runs 60 s after start, then an hour after its previous pass ends: queued renders first (also woken
  2 s after a request), then each live camera's rolling day, week and month, cut on the owner's calendar
  (`film-periods.ts`). It walks back from the open period and stops at the first period without stills or with an
  up-to-date film, so a gap is a wall later passes never cross. A one-shot 30-day backfill after a start (Chris,
  2026-09-23) exists only on the hotfix branch `patch-2026-09-23`, not in this builder.
- **A week a grow stood in a place for only a part of has a second film, of that part** (Chris, 2026-12-24: first the
  week a grow began in, then also the one it ended in and one it moved in; whoever reads a grow from outside is played
  only films that lie wholly inside one of its stays, and had none of those days). `partsOfWeeks` cuts the parts from
  the stays, a moved week in one per place; the last stay of an ended grow ends with the grow (`livedStays`). The film is
  a `week` one whose `spanEndsAt` says where its part ends, and `partOfWeek` in the API; the week's own has neither, and
  both may begin at the same instant, so **no reader may take any week film for the week's**: the weekly recap, a
  request for that week and the camera page's "Week" ask for the one without. That it stands beside the week's own
  (`filmPartsOfWeeks`) and never in its place is the session's decision: a film cut in two was tried first, and deleted
  good films wherever a part could not be made as well as before - stills thinned to one an hour or swept, an encode
  that failed, films from before the app rewrite, whose weeks ran from Thursday to Thursday. Chris was told so before he
  asked for the last and the moved week in the same way.
- **Every phase of a grow has a film of its own, made and kept up to date by the builder** (Chris, 2026-12-25, on a
  public grow whose five days of veg played a week film of days 4 to 11: no week begins or ends where a phase does).
  `filmPhases` cuts one per phase, place and camera from the grows themselves (`phaseStaysOf`, the same stretches the
  chapters are told by), a split's phase too; grows side by side that share a phase share its film. It is a `phase` film
  with `spanEndsAt` set (`isKeptOfAPhase`, `keptOfPhase` in the API; the end of time while the phase goes on), which one
  somebody asked for has not, so neither takes the other's place, and the camera page offers no rest of it: asked for, the
  rest would replace the film somebody had put together. How it is made is the session's choice: at most a minute long, the open one
  made again after a sixtieth of the phase, between 1 h and 12 h; frames taken in the dark left out by the still's own
  `lit`, or the light output where it says none, unless less than a quarter was lit, as while drying. That is the default of the
  camera's `phaseFilmNights`, which shows the nights (Chris, 2026-12-25); the film keeps in `withNights` which it was made
  under, so a change has it made again at once - as far as retention lets it. `framesFrom` says when its first picture was
  taken: a camera hung up later has a film that begins with the phase all the same, and the diary goes by what is shown. A first phase corrected
  to before the grow's place (`placements`) begins has a film from there on only, and moving the grow's start moves both; carrying the
  place along in `correctPhase` was tried and taken out: undone, it left a share link days from before the grow. A phase moved,
  ended or deleted gives up its old film once the new one is there. A phase that began before what retention keeps is not made
  again, so with short retention an open phase's film stops there and the weeks tell the rest; so they do for a guest
  whose access ended within a phase. A pass begins films of phases that are over for 15 minutes only, since an install
  new to them has years of those and the next day's film waits for the pass to end. A film whose camera was moved while it
  was made is not stored (`stoodSo`, the rolling films too): it would show the new place to those who may see the old.
- **The whole grow has a kept film as well** (`growStaysOf`, `isKeptOfAGrow`, `keptOfGrow`; Chris, 2026-12-25: the film of
  the whole grow was wrong). Until then its card played the films of the phases one after another, each cut to a minute of
  its own, so two weeks of drying ran longer than two months of flowering. The form is the session's choice:
  - One per place, all at one pace (`filmedFor`, the time any camera filmed the grow). The film of a place it has left is
    made again as the grow gets a quarter longer and once it is over (`outOfPace`), or a veg tent would run ever more
    slowly than the tent after it - but never one retention took pictures of, which is also the film of its phase or
    stay once that ends elsewhere, unless the pictures left show more (`keepWhatIsGone`). Of a grow that is over only a longer interval counts: what was
    filmed gets shorter day by day while retention takes its first place's pictures, and the later films would be made
    again each time. What retention took is asked of a film's first picture, not of where its span begins
    (`losePicturesBefore`): a camera hung up late has lost nothing from before.
  - Dark frames are chosen phase by phase, so the drying is in it, by every other frame, as a day of it would else run
    twice as long.
  - Only for a camera with Premium, as the film of a whole grow somebody asks for is; none where the grow is one phase in
    one place, whose film shows the same.
  - A split does not end it where plants remained: stays that follow on one another in a place count as one (`spellsOf`),
    for what a stranger may watch too.
  - `GrowChaptersService.filmsOfWhole` tells it (`films` beside the chapters) while it leaves out next to nothing the
    chapters show; else the phases' films are played, as without Premium. Of two grows in one tent each has its film, told
    apart only by when they begin and end: it has to lie in a stay of this grow (`liesInAStay`). One that begins with a stay and runs past its end is
    told only where no other begins there: after an end put back it is this grow's until it is made again, but beside a
    film of this grow it is that of one that came at the same instant and stayed on (`keptWithin`).
  - The camera page picks from the camera's own films, so it leaves out a kept film that begins before the grow came to the
    place (`cameAt`, `film-spans.ts`): it is of a grow that stood there already.
  - Where Premium ends during a grow, the kept film stays and is filmed on no more: the diary goes back to the phases'
    films once it falls behind, the camera page goes on playing it (left so by the session; not put to Chris as a question).
- **A chapter plays the kept film**, one for a stretch, and the week films only for a day or more no phase film shows. One
  somebody asked for is played instead while it leaves out less than a day of it (`filmsToldOf`), on the camera page too (`filmOf`).
- Every pass looks at every stay of the camera's places, so grows from before have the parts made too, also from thinned
  stills; one whose start or end was corrected gets a new one and the old one stays. A part is only made where the week's
  own runs across one of its ends. A day and a month have none, which no diary plays. A stay cut because its owner lost
  the access to the place (`seenUntil`) has none either: that is worked out per read and may end again. The grow's own
  diary and report tell such a week by the parts for its owner as well, unless the films of the grow alone, of any
  camera, leave out a day the week's own shows of it, or most of it and tell nothing else of that week; and they leave out the part of another
  grow that stood beside it (`watchableOf`). The measure is the time a film shows of the grow, never its length: the
  whole week of a tent the grow left on its first morning is longer than the part of the tent it moved to.
- The open period is rebuilt only after 1 h (day), 4 h (week) or 12 h (month) of new stills past the film's end, a
  closed one once - it counts as unfinished only while a still lies a whole frame interval past its film's end, since
  that end is the last frame and stills come closer together than frames do. Frames at least 2, 14 or 60 min apart, 25 fps; fewer than 13 frames make no film. ffmpeg
  `-threads 1`, libx264; SD bounds the longer edge at 1280 (a portrait camera's film is 720x1280, not upscaled), HD as
  captured; cameras without Premium get SD and a mark.
- **Encoded and packed for every browser** (`film-container.ts`, `PLAYABLE_EVERYWHERE`): `libx264 -crf 23 -pix_fmt
  yuv420p -tag:v avc1 -movflags +faststart`. Films were H.265 (libx265 `-crf 30`) until 2026-12-08, and played in
  no browser on Windows: Windows decodes H.265 only with a graphics chip that can and, in Edge and Firefox, the paid
  HEVC extension from the Microsoft Store - the film loaded and stayed black. Before that (2026-12-07) no film played
  on an iPhone, iPad or Mac either: ffmpeg names an H.265 track `hev1`, which Safari refuses (`hvc1` plays), and a
  4:4:4/4:2:2 JPEG makes the encoder write a profile no browser decodes, hence `yuv420p`. (What still played there
  was Verlauf's scrubbing through stills, no video.)
- **CRF 23, for a new film and a repacked one alike** (Chris, 2026-12-09: the films must not lose that much quality).
  The first H.264 films took CRF 31, which matched the H.265 films at 30 - and both smear the edges of leaves
  visibly. Against the stills of a real grow day (300 frames at 1920x1080): VMAF 76 for H.265 at 30, 75 for H.264 at
  31, 88 at 26, 95 at 23, 98 at 20; `-preset slow` gains nothing measurable. At 23 that day (758 stills) is 41 MB
  instead of 14 MB, at 20 a film is about as large as its stills. The H.265 film of that day encoded again: at 31 it
  falls to VMAF 67 and shrinks by a third, at 23 it keeps 74 (93 against the H.265 film itself) and about doubles,
  at 20 it keeps 75 and nearly triples.
  Films stored before are encoded again in place under their own id, at the end of the builder's first pass after a
  start (`repackOldFilms`), after the rolling films, thinning and sweeps, which should not wait for it (four real
  H.265 day and week films at 1080p took 14 s together on a local stack at CRF 31; at 23 a film about doubles in size). Which films
  are left is read off the rows, never off the films: `media.filmFormat` is `FILM_FORMAT` on every film written or
  repacked since, null on one from before, `FILM_UNREADABLE` (0) on one ffprobe or ffmpeg could not read, which is
  left as it is. A start then costs one query on a partial index and fetches nothing from GridFS or S3 once every
  film is done - Chris, 2026-12-09: a start must not load every film from the store (the first version read each
  film's first 4 KB on every start). A later change of format takes the next number and is picked up the same way.
  H.264 in 4:2:0 (the old app's) is only copied with the index moved first, everything else is encoded again. A
  film is missing for the moment its new bytes upload (GridFS keeps one file per id); a failure of the store or the
  disk, or a start that stopped midway, is picked up on the next start.
- Rebuilding loses frames once thinning has run (a day older than 7 days: ~288 frames instead of ~720), so deleting
  films to regenerate them is not free.
- ffmpeg stretches every frame of a film to the size of its first. A rolling film copies stills as stored, so when its
  frames differ in size (a camera turned, a resolution change) each is fitted - letterboxed - into the newest frame's
  size instead (PR #132). A composed film is drawn at the size it was asked for and needs no fit (PR #91).
- **A camera taken off the account can still be filmed**: a film is made from stored pictures and asks the camera for
  nothing, so whoever unpairs after the harvest makes the
  grow's film then, and the builder still makes the films of its phases and of the parts of weeks. Only the rolling films stop.
- The composer (`POST /v1/cameras/{id}/timelapses`) queues a render and answers 202 (200 when that film exists);
  overlays and the mark are SVG composited with sharp, because ffmpeg's text filter needs fonts and freetype. A film
  of a span still running ends at its last frame, so the hourly pass carries it on and a later tap films the rest:
  where the film of today, of the phase or of the grow stops more than 10 minutes short of the newest still in its
  span (the server's own `STILL_FRESH_FILM_MS`), the camera page offers "Rest ab 08:55 filmen" under its buttons
  (`filmReachesTo`), which asks for the same span up to now, put together as the film there is (`restOf`).
- **What a film is a film of** (`filmsOfSpan`): a day, week, month, phase or grow is known by where it begins, a
  `custom` range by both ends, kept in `media.spanEndsAt` because `endsAt` moves to the last frame. Asked for again
  while no newer still lies in its span, it is answered as it is. Otherwise a new version is queued beside it and
  names it in `media.replaces`: a phase's, a grow's and a chosen range's film plays until the new one is made
  (`takePlace`), and stays where that fails. Where a grow still names the old one after the new one is made - the new
  one did not become that grow's film - the grow keeps it and both stand; the page plays the one made last. The bytes
  and `ready` are one write, and a film that was made but had not taken its place when the server stopped takes it at
  the next start (`filmsWithoutTheirPlace`). A rolling film goes at once, since the builder, the diary and the weekly
  mail read one per period.
- **A film whose pictures retention has deleted is never made again** (decided while building, 2026-12-22: filming
  the rest must not replace a film by one that lost its beginning, whatever the retention switch says). `sweep`
  writes, once and before the first still goes, `media.picturesGone` on the films of a phase, a grow or a chosen range that begin before what it deletes, also
  those that show the camera as their second, so it holds once the switch is off again. Asked for as it is, such a
  film is the answer; put together differently it is refused (422 `pictures_gone`); a version already waiting fails
  rather than replace it. The page offers no rest; it says that pictures may be missing and names the way that is
  left, a range of one's own ("Eigener"), which is another film. Films from before were marked by migration 043 where
  the camera has no still left from before the end of the film's first day but those a diary holds; a camera that was
  off on the first day it ever had is marked wrongly, hence the "may". The builder's open month is not held back: it is made of what is left.
- **A render cut off by a stop** is queued again by the first drain after the start (`requeueRendering`), before this
  process renders anything itself, and drops what bytes the first try left under its id. **After three starts it is
  given up** (decided while building, 2026-12-22; `media.renderStarts`, `gaveUp`), since the render itself may be what
  ends the process: it is failed, the builder leaves it alone, and only a tap tries it again - the button of its span, or
  "Noch einmal versuchen" on its row under "Alle Filme". **A film that failed** is
  never the answer to a request: the next tap makes it. The builder makes a failed rolling film again too, at most
  once a day and after every start, so one that always fails does not cost an encode an hour.
- **A film of a whole grow becomes the film of the grow that begins where it does** (`attachGrowFilm`), not of the
  youngest one in the space; one no grow begins with belongs to none. The climate drawn in is the camera's own
  device's where that stood in the filmed place too, else that of the device that steered the place (`steeringOf`,
  as the place's curves), read only while that device stood there. A frame is left out as dark only where a light value lies near it - within two steps of the
  series, at least an hour (`lightReachMs`) - so a controller moved out at night does not darken every picture after.
- **A reader with a time window sees a film only if all of it lies inside**, so a phase filmed on past the end of
  a guest's stay or a link's window is no longer shown to them, where the shorter film was.
- The climate overlay draws its curves and cursor below its row of readings (`timelapse-overlays.ts`), so a spike
  does not run through a figure. Type, plates and margins are sized by the frame's short side, so a portrait
  (9:16) film reads as a landscape one does; a frame's caption is the diary line nearest it within half an hour
  (`captionAt`; the first in that hour hid a line written ten minutes after another), and over the climate box it
  widens past the box as far as its words need, up to the frame's margins, and is cut only there. Its width is
  reckoned from Inter's own advance widths (`ADVANCES`, read from the face's `hmtx`; an unmeasured character
  counts as a wide letter, a CJK one as a whole size): guessed at 0.55 of the size a letter, the "…" came a fifth
  before the bar's end. A film's day badge counts the grow's day as every screen and the share card do - from its
  origin, the earliest of its start and its phases (`growOriginOf`), on the owner's calendar (`growDayAt` in the
  owner's zone) - and draws none before it (the eleventh whole-app walk found a film reading "Tag 1" where the screens
  said 31). The curve runs by time from the first reading
  to the last, so it fills its box, and breaks where readings stop for longer than two windows or `VALUE_AGE`'s
  stale limit, as Verlauf breaks at a gap (`curveStrokes`; the third whole-app walk found a 9:16 caption cut at
  62 % of the frame, a 16:9 curve in the middle of its box and a 7-hour gap bridged by a line).
- **A film whose every frame in the span was taken in the dark is refused at the request** (the redesign session
  of 2026-11-14): 422 `all_dark`, decided by the render's own frame choice (`framesFor`, `whyNoFilm`), so nothing
  is queued that would fail later; asked with the lights-off frames it is made. **A span with fewer than 13
  frames is refused the same way** (422 `too_few_pictures`, lights-off frames or not): a day film asked for early
  was said to be on its way and failed 8 ms later. The camera page says either reason where the film was asked for, in
  the warning's colour and in the app's own words, naming what films them - a
  timelapse of one's own with "Bilder aus der Dunkelphase" - in words that hold on the page and in the composer. The
  button is still offered: no route says beforehand whether a span is dark. While a film plays on a desktop it is as wide as the still beside
  it.
- A good pass logs nothing; check `media` rows of kind `timelapse` per `window` instead.

## A camera that moves (`common/v1/camera-placements.ts`)

- **A picture belongs to the place the camera stood in when it was taken, and to that place's people** (Chris,
  2026-12-22). Until then every picture went by where the camera stands now, so a camera carried to another tent
  took its pictures along: the new tent's guests saw them, and the old one's no longer did.
- `cameras.placements` keeps the stays, written by everything that moves a camera (`placeCameras`): its settings, the
  device it hangs off, a claim, a pairing that brings it back, an account deletion. It follows the devices' rules: a move
  taken back within five minutes never happened, the first stay reaches back. Time in no place is a stay with a null
  place, and what is taken then is the owner's alone. A move noticed later cannot be corrected backwards.
- A film names the places it shows in `media.filmedIn` and is for those who may see every one of them; one without the
  field is its owner's. A rolling film is cut where the camera moved, one a place. Asked for, a day, week or month
  is filmed in the place of the instant asked for, else the last of the period, a phase or a grow in the places the
  grow stood in too, a chosen range in all the asker may see. A stay nothing was taken in is no place of a film: a
  device given up and claimed again into the same tent stood nowhere in between, which kept the tent's people from
  every film across that gap. Where a film of that span shows a place the asker does not see, it is refused (403
  `film_of_other_places`): made anew it would take that film's place.
- The camera itself - its page, settings, list of films - opens for the people of the place it stands in now, and
  shows them its pictures from there. Those of the old place find theirs in Verlauf and in the diary, where a picture
  leads to its camera only if that is among the reader's own (`useCamerasToOpen`).
- `lastStillAt` is null for anybody but the owner until the camera has delivered where it now stands, and in a place's
  own answers for the owner too. The screens then say that no picture has come from **here** yet, not that none ever did.
- Migration `044-camera-placements` could read past moves only off the device a camera hangs off. A stream camera moved
  by hand, a camera whose device was changed or given up, and a move from before devices kept their placements are
  taken as never moved: all their pictures so far are those of the place they stood in on the day of the migration.
  A stay without a still is none of a film's places only where it began within the install's shortest still retention
  (three years, or `PREMIUM_FREE_STILL_DAYS` where free cameras are swept); an older one keeps its place, because which
  stills are left cannot tell: retention spares those a diary holds. A stay under an hour, older than 90 days, may have
  lost its few to thinning and is then taken for one without pictures.

## Deleting stills (`still-deletion.service.ts`, `screens/camera/pictures/`)
Somebody may have been pictured who should not be, so a grower deletes single stills or a span of them, and they go
out of the films too. Chris's decisions (2026-11-27):
- **Immediately and for good**: no trash, no undo (the toast has no "Widerrufen").
- **Only camera stills (`kind: still`) of the one camera chosen.** A still a diary line names (`mediaIds`) or a
  grow's `coverMediaId` is not deleted ("ohne Tagebuch", read so and confirmed by Chris with the page below); it
  stays in the films too, and goes by taking it out of the diary first.
- **Single stills are picked from a strip of thumbnails**, no gallery of their own.
- **Films are not deleted directly** - no route or button of the camera page offers it.

How it works:
- `POST /v1/cameras/{id}/still-deletions` deletes, `.../preview` answers the same `StillDeletionImpact` deleting
  nothing; both need `manage` on the camera, so never a share-link guest or the demo. A selection is `ids` (at most
  `MAX_PICKED_STILLS`) or `startsAt`/`endsAt`, both inclusive, with `except`; anything else is 400
  `selection_unclear`. The answer counts what goes, lists what a diary keeps (`kept`), the selection hour by hour in
  the owner's zone (`hours`, which the page lays its strip out from) and the films. `DELETE /v1/media/{id}` of a
  camera's still goes through the same service and answers 409 `held_by_diary` for a still a diary keeps.
- Every film whose span holds a deleted still - its own camera's, or another camera's split film showing this one
  (`render.secondCameraId`) - is deleted at once and queued anew as it was made (`TimelapseService.remake`): a
  builder-made rolling film (`render: null`) as the plain film of its whole period with the dark frames kept, so the
  render path frames it (1500 frames, not the builder's spacing) until the builder refreshes an open period. A
  queued film is left alone: it renders from what is left. Fewer than 13 stills left in the span: no new film, and
  a grow whose `filmMediaId` named it loses it, as with every film deleted (`MediaService.deleteMany`).
- The renders are queued by the deletion because the builder's walk stops at the first up-to-date period
  ([Timelapses](#timelapses-timelapseservicets)) and would never reach an older film.
- Races: `stillsErased` counts a camera's deletions, and a rolling film encoded from frames read before one is not
  stored - the period is encoded again. A render whose row was deleted while it ran keeps nothing: `MediaService.fill`
  drops the bytes when the row is gone, and no grow is told of it.
- Backups, finished exports (gone after 24 hours) and a browser's cache keep what they hold.

The page, as Chris agreed it before it was built: a row "Bilder löschen ›" on the camera page for `manage` only, opening `/cameras/:id/pictures` on the
slider's day (`?date=`, else today). From/to with date and time; the strip newest first, one row per hour that
scrolls sideways and is read once in view (`useStillsOf`, 120 a page); a span longer than a day shows each hour
folded to one tile. Nothing is picked at first, a tap toggles one, "Alle auswählen" takes the span (sent as the span
with `except`); a diary's still is drawn locked. "n Bilder löschen" asks in the danger style, naming the films made
again and the ones left without enough pictures, from a preview of exactly that selection.
