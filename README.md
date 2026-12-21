# orienteering-formats

File formats shared by orienteering apps:

- **ControlFreak** (course setting) writes `.cfpack` and `.cfproj` files.
- **ControlFreak Event** (competition administration) reads them, and sends competitions and
  start lists as QR films.
- **The start clock** (startklocka) reads start lists from ControlFreak Event's QR films.
- **The runner app** (run.controlfreak.se) reads courses from the QR links ControlFreak
  prints for virtual controls.

Keeping the format code here means both apps read and write the files the same way, and
a change to the format is a deliberate new version rather than a silent break.

## Use

Depend on a tagged version, never on a branch:

```json
"orienteering-formats": "github:ControlFreak-orienteering/orienteering-formats#v0.15.0"
```

Reading a pack or project file (e.g. in ControlFreak Event):

```ts
import { FormatError, looksLikeCfpack, readCfpack, readProjectFile } from "orienteering-formats";

try {
  if (await looksLikeCfpack(file)) {
    const { envelope, map, layers } = await readCfpack(await file.arrayBuffer());
    envelope.exchange; // courses and controls, or null in files from before v0.2.0
    map?.bytes;        // the original map file (.ocd/.omap), byte for byte
    layers;            // other map files drawn with it, e.g. its base map; often []
  } else {
    const envelope = readProjectFile(await file.text());
  }
} catch (e) {
  if (e instanceof FormatError) e.code; // "wrong-format" | "newer-version" | "unreadable" | "empty"
}
```

Writing (ControlFreak):

```ts
import { createProjectEnvelope, writeCfpack, writeProjectFile } from "orienteering-formats";

const envelope = createProjectEnvelope({ writtenBy: "ControlFreak", project, work, exchange });
const text = writeProjectFile(envelope);                          // .cfproj
const blob = await writeCfpack(envelope, { bytes, name, id });    // .cfpack
const withBase = await writeCfpack(envelope, map, [baseMap]);     // .cfpack with map layers
```

The package has no runtime dependencies; TypeScript, Vitest and xmldom are only
development tools. It uses `CompressionStream`, `DecompressionStream`, `Blob`,
`TextEncoder` and `TextDecoder`, which every current browser and Node 18+ have.

## Contents

- **`.cfproj`**: a project as indented JSON, without the map. See `src/cfproj.ts`.
- **`.cfpack`**: the same JSON as a header, followed by the map file, in one binary
  file. The byte layout is documented in `src/cfpack.ts`. Since v0.30.0 a pack can also
  hold map layers, other map files drawn with the map (such as the base map under a layer
  of ski tracks). Such a pack is format version 2, which older versions of the package
  refuse as `newer-version`; a pack without layers is still version 1.
- **IOF XML CourseData, Purple Pen and OCAD** course files, read into the same form as the
  exchange section, and IOF XML CourseData written from it; see "Course files from
  other programs".
- **IOF XML StartList** files (Eventor, timing programs), read into the start list
  form of the QR film, and written from it for Eventor's start list import; see
  "Course files from other programs".
- **IOF XML ResultList** files (Eventor, MeOS, WinSplits, Livelox), written from a
  results form of the package's own; see "Course files from other programs".
- **Live competitions from QR codes**: create or update a competition on ControlFreak
  Live from Run course links, without a login; see "Live competitions from QR codes".
- **Errors** are a `FormatError` with a `code`; each app turns the code into its own
  text.

Both files hold the same JSON object (the *envelope*):

| Field       | Content                                                                 |
| ----------- | ----------------------------------------------------------------------- |
| `format`    | always `"controlfreak-project"`                                         |
| `version`   | format version, `1`                                                     |
| `writtenBy` | name of the app that wrote the file; information only                   |
| `savedAt`   | milliseconds since 1970                                                 |
| `project`   | `name`, `mapName`, `mapId` (content hash), `scale`, `origin`            |
| `work`      | ControlFreak's own course model. **Other apps must not read it**; this package passes it through as `unknown`. |
| `exchange`  | optional; courses and controls for other apps, see below                |
| `map`       | `.cfpack` only: `name`, `id`, `encoding` (`gzip`/`raw`), `byteLength`; in version 2 also `storedLength` |
| `layers`    | `.cfpack` version 2 only: the map layers, each like `map`               |

## QR films and start lists

`orienteering-formats/qr` moves data between devices with a camera, with no network:

- **QR film** (`encodeFrames`, `FrameCollector`): a text is compressed and cut into QR codes
  (`CFQ1|<id>|<index>|<count>|<data>`), shown in a loop on the sending screen and collected
  in any order by the receiver. Moved here from ControlFreak Event; the frames are unchanged.
- **Start list** (`writeStartList`, `readStartList`), format `cf-startlist`: who starts when,
  for the start clock. Each runner has `time` ("HH:MM:SS") and `name`, and optionally
  `club`, `class`, `card`, `start`, `course` and `late`. Later versions only add fields, and
  the reader ignores what it does not know, so a start clock keeps reading lists from newer
  versions of ControlFreak Event. Since v0.35.0 a runner can also carry `id`, the runner's
  id in ControlFreak Event, so that the start check below can name the runner.
- **Start check** (`writeStartCheck`, `readStartCheck`), format `cf-startcheck` (since
  v0.35.0): what the start officials marked on the start clock, sent back to ControlFreak
  Event when the start is over. Only runners that differ from the start list: `dns: true`
  (did not start), `newCard` (started with another card than `card`) and `newTime` (a late
  start: when the runner actually started, "HH:MM:SS"). Each row has
  `name` and, as on the start list, `id`, `class`, `time` and `card`, so the receiver can
  match it on the id, or on name, class and time when the list had no ids.
- **Clock code** (`writeClockCode`, `readClockCode`, `ClockSampler`): a QR code with the
  sender's time (`CFT1|<milliseconds since 1970>`), redrawn several times a second, so that
  the start clock can set itself to ControlFreak Event's clock. `ClockSampler` keeps the code
  that arrived with the least delay; its `offsetMs` is what to add to the receiver's clock.

```ts
import {
  encodeFrames,
  FrameCollector,
  readStartCheck,
  readStartList,
  writeStartCheck,
  writeStartList,
} from "orienteering-formats/qr";

const frames = await encodeFrames(writeStartList(list)); // show these as QR codes
const collector = new FrameCollector();
collector.add(textFromCamera); // until collector.complete()
const received = readStartList(await collector.payload());

// Back from the start: only who did not start and who changed card.
const back = await encodeFrames(writeStartCheck({ createdAt, competition, runners: [
  { id: "4f1c…", name: "Anna Ek", class: "D21", time: "10:02:00", card: 123456, newCard: 2034567 },
  { id: "c7d2…", name: "Cia Dahl", class: "D21", time: "10:04:00", newTime: "10:09:00" },
] }));
const check = readStartCheck(await otherCollector.payload());

// Clock code: the sender redraws writeClockCode(Date.now()) about ten times a second.
const sampler = new ClockSampler();
sampler.add(textFromCamera, timePictureWasTaken); // for a few seconds
sampler.offset(); // { offsetMs, samples }, offsetMs > 0 when the sender is ahead
```

Errors are `FormatError`s with a code (`wrong-format`, `unreadable`), for the app to put
into words.

## Live results sites

`orienteering-formats/cf-live` is the ControlFreak Live protocol: how ControlFreak Event
sends live results to a site an organiser runs, often built by a vibe-coding tool from the
prompt the app gives. The full description is `docs/custom-live/protocol.md` in
ControlFreak Event.

- **The app** reads the site's `info` (`parseInfo`), agrees on version, mode and encoding
  (`agree`), and builds delta uploads (`deltaBetween`).
- **The site** answers `info` (`infoAnswer`) and checks and applies uploads (`applyUpload`),
  after checking the key.
- `dist/cf-live.js` imports nothing, so a site can load it alone, pinned to a tag:

```ts
import { applyUpload, infoAnswer } from
  "https://cdn.jsdelivr.net/gh/ControlFreak-orienteering/orienteering-formats@v0.15.0/dist/cf-live.js";
```

**Compatibility:** sites are built once and rarely rebuilt, so the app agrees with every
site ever built. Within a protocol version fields are only added; a breaking change is a new
version, and the app keeps speaking every old one (`CF_LIVE_VERSIONS`). `info.prompt` tells
which prompt a site was built from (absent means 1), so the app can suggest rebuilding. The
`info` answers of every prompt version are frozen in `test/fixtures/cf-live/`.

## Live punches from ControlFreak Run

`orienteering-formats/run-live` is how ControlFreak Run sends a runner's punches to
ControlFreak Live, and how the site ranks them. A run goes either to a competition or, on
any course, to the course's page on the site, without a competition.

- **The organiser** creates the competition on the site, which gives a runner link
  (`runLiveLink`, `https://run.controlfreak.se/live#b=<base>&k=<key>`) for a QR code at the
  start or on the map.
- **Courses without a competition** need no organiser and no key: the phone sends to the site's keyless address,
  `{origin}/api/public/cf-run/open` (`RUN_LIVE_OPEN_PATH`, `runLiveOpenBase(origin)`), with
  the course link in the body (`courseLink`). The site groups the runners by
  `openCourseId` from `orienteering-formats/run`: the first 16 hex characters of the SHA-256
  of a canonical text of the course (`openCourseKey`: kind and score rules, start, control
  codes and positions on the 1e-5° grid, finish; not the name; score controls sorted). Two
  links of the same course meet on the same page; a control moved by a metre or given
  another code makes another course.
- **The phone** reads the link (`parseRunLiveLink`), makes an id and a secret for the run
  (`newRunnerId`) and sends the whole run each time with `PUT {base}/runners/{runnerId}`
  (`runLiveRunnerUrl`): the runner's name, the course's name and control codes, the start,
  the punches and the finish, and optionally the runner's club, the course link and what the run
  was made with (`device`: the watch's part number or a short phone description, since v0.21.0;
  for the developers, not in the standings). Never the track or any
  position. The secret keeps one runner from overwriting another, on the keyless address too.
- **The site** checks each upload (`parseRunLiveBody`, which keeps `club` and `device` (at most 60
  characters each) and `courseLink` within limits and drops them otherwise, and drops unknown
  fields), refuses another secret for a runner it already
  holds, and ranks the runners per course (`runLiveStandings`, each row with the runner's `club` or null).
  On a fixed-order course each control takes the first punch at it after the control before,
  in the order the punches were made, as Run's own result and MeOS do (since v0.16.1): a
  control passed early, or a code that is on the course twice, does not count out of order.
  The phone sends the run as soon as the runner is ready, before the start time, and reports
  the start beep as `startedAt` (null until then; since v0.17.0). Rows say `started`;
  senders without the field count as started. `runLiveAbandoned` tells a site which runs
  never started `RUN_LIVE_START_GRACE_MS` (2 minutes) after their start time, to leave out.
  A run the runner ended themselves sends `manualFinish: true` with `finishAt` as the moment
  they ended it (since v0.27.0): its row keeps the `time` but is never `complete` or placed,
  and says `manualFinish`. Senders without the field count as reaching the finish.
  A runner who pressed Start away from the start point and walks there sends `toStart: true`
  with `startedAt: null` and `startAt` as the moment they pressed Start (since v0.34.0); at the
  start point the run comes again with the real start and without `toStart`. Rows say
  `toStart` while it lasts, and `runLiveAbandoned` waits `RUN_LIVE_TO_START_GRACE_MS` (one
  hour) for such a run instead of two minutes. Senders without the field work as before.
  On a score course the penalty is per started minute past the time limit, counted at the
  finish; rows give `points` after the penalty, `pointsTaken` and `penalty` (since v0.24.0).
  Points go below zero when the penalty is larger, as in Run's own result (before v0.24.0
  they stopped at zero).
- `dist/run-live.js` imports nothing, like `cf-live`; `openCourseId` is in
  `orienteering-formats/run`, since it reads the course link.

**Compatibility:** runner links are printed, so `parseRunLiveLink` must keep reading every
link ever made. Within version 1, fields are only added (`club`, `courseLink` and `device` are such fields); a change an older site would misread is a new version. Course ids name pages
people link to, so `openCourseKey` and the hash never change (pinned in
`test/run-frozen.test.mjs`).

## Live competitions from QR codes

`orienteering-formats/live-competition` (since v0.19.0) is how ControlFreak Run and
ControlFreak Course create or update a competition on ControlFreak Live without a login.

- **The client** builds a request with `liveCompetitionRequest(name, courses)`. Each course is
  a Run course link or only its data (the text after the `#`); everything up to the first `#`
  is cut, empty and repeated courses are dropped, and a name over 120 characters is cut. It
  gives null for an empty name, no courses or more than 100 courses
  (`LIVE_COMPETITION_NAME_MAX`, `LIVE_COMPETITION_COURSES_MAX`). It sends one `POST` with the
  JSON to `liveCompetitionEndpoint(origin)`, `{origin}/api/public/cf-competition`
  (`LIVE_COMPETITION_PATH`).
- **The site** reads the body with `parseLiveCompetitionRequest` (same rules and limits) and
  answers `200` with `{ id, url, owned, published, outcome, taken }`: the competition's id and link,
  whether it has an owner on the site (`owned`, since v0.20.0; only the owner changes an owned
  competition, and a signed-in user takes over one without an owner on the site), what it did (`created`, `replaced` or `added`) and the courses it
  left in other competitions (`taken`, each `{ course, competition, owned }`; `owned` since
  v0.20.0). Other answers: `400` bad request, `409` every course taken by other competitions
  (with the same `taken` list since v0.20.0; read it with `parseLiveCompetitionConflict`), or the competition got an owner while the request was running ("owner changed"), `413` body too large, `429` too many new competitions from one address, `500`. CORS as in cf-live.
- **Publishing** (since v0.20.0): the request may hold `publish: true | false`
  (`liveCompetitionRequest(name, courses, publish?)`, set only when given), and the answer
  `published` (boolean, missing from older sites) says whether the results are public. Absent
  `publish`: a new competition is hidden, an existing one is unchanged.
- **The client** reads the answer with `parseLiveCompetitionResponse`. v0.19.0 sites also
  sent a 4-character admin `code`; since v0.20.0 the site sends none. `code`,
  `LIVE_COMPETITION_CODE_ALPHABET` and `normaliseLiveCompetitionCode` stay for older readers.
- **Organiser and date** (since v0.22.0): the request may hold `organiser` (the organising
  club, 1–120 characters) and `date` (the first day, `YYYY-MM-DD`). The site sets the organiser
  on a new competition and on an existing one when given, and the date on a new competition
  and on one without a date. A value that is not usable is dropped, not refused; absent means
  unchanged. Build with `liveCompetitionRequest(name, courses, publish, { organiser, date })`.
- **Hidden until a day** (since v0.33.0): on the site a competition whose results are not
  published is hidden — not listed, and neither it nor its results shown to anyone but its
  owner. `publishAt` (an ISO 8601 instant) makes a hidden one publish itself then; `null`
  clears it, absent leaves it. Send it with `publish: false`. `livePublishAtDay("YYYY-MM-DD")`
  gives midnight at the start of the day in the creator's time zone, and
  `liveCompetitionPublished(published, publishAt, now)` whether it counts as published now.
- **Linking an app to a Live account** (since v0.20.0): the app opens
  `liveLinkUrl(origin, app, returnOrigin)`, `{origin}/koppla?app=<run|course>&origin=<returnOrigin>`
  (`LIVE_LINK_PATH`). After sign-in the page posts a `LiveLinkMessage`
  (`liveLinkMessage(app, key, account)`: `{ type: "cf-live-link", v: 1, app, key, account }`,
  the key being 43 characters of base64url and `account` the e-mail) to `returnOrigin`. The app
  reads it with `parseLiveLinkMessage` (null for anything else) and must also check that
  `event.origin` is the Live site. It then sends `liveCompetitionHeaders(key)`, which adds
  `Authorization: Bearer <key>`; the site reads it with `parseLiveCompetitionKey`. A key the
  site does not know gets `401 {"error":"unknown key"}`: the app forgets the key and retries
  once without it.
- `dist/live-competition.js` imports nothing, like `cf-live`.

**Compatibility:** within version 1, fields are only added; anything else is a new version.

## Course links for virtual controls

`orienteering-formats/run` writes and reads the course in the QR links for the runner app:
`https://run.controlfreak.se/#<payload>`. ControlFreak prints the link as a QR code; the
runner app reads the course from `location.hash`. The course sits after `#`, so it never
reaches a server.

```ts
import {
  decodeRunCourse, encodeRunCourse, FormatError,
  runCourseFromHash, runCourseQrSegments, runCourseUrl, type RunCourse,
} from "orienteering-formats/run";

const course: RunCourse = {
  v: 1,
  name: "Testbana",
  start: { lat: 61.3, lng: 17.06 },          // or null
  controls: [{ code: 31, lat: 61.3021, lng: 17.0635 }],
  finish: { lat: 61.3002, lng: 17.0605 },    // or null
  score: null,                               // or { timeLimitMinutes, penaltyPerMinute }
};
runCourseUrl(course); // "https://run.controlfreak.se/#160P..."

try {
  const read = runCourseFromHash(location.hash); // null when there is no fragment
} catch (e) {
  if (e instanceof FormatError) e.code; // "unreadable" | "newer-version"
}

// The QR code: the prefix as a byte segment, the payload as an alphanumeric segment.
const { prefix, payload } = runCourseQrSegments(course);
const qr = QrCode.encodeSegments(
  [QrSegment.makeBytes([...new TextEncoder().encode(prefix)]), QrSegment.makeAlphanumeric(payload)],
  QrCode.Ecc.MEDIUM,
);
```

- **Payload**: binary, written with the 43 characters `0-9A-Z$*+-./:`, two bytes as three
  characters and a last odd byte as two (like base45, RFC 9285, without space and `%`).
  They are all in the QR alphanumeric mode and need no escaping in a URL fragment. The
  whole fragment is the payload.
- **Build the QR code from two segments.** Encoding the whole link as one text puts it in
  byte mode, because the prefix is lower case, and loses the gain (version 12 instead of
  10 for 25 controls).
- **Content**: version byte, flags (finish, start, score course), name (UTF-8), and start,
  controls (code, position) and finish. Positions are in 1e-5 degrees (about 1 m), each a
  delta from the one before. A score course (rogaining) also has a time limit in minutes,
  a penalty per started minute over it, and points per control. The byte layout is in
  `src/run/course.ts`.
- **Versions**: the first byte is the version, read before anything else; a payload from
  a newer version is refused with `newer-version` without reading the rest.
- **Optional fields**: after the finish come optional fields until the end, each a type,
  a length and the data. Readers skip the types they do not know. None is defined yet.
- **Size**: 25 controls over 3×3 km give a 224-character payload, a QR code of version 10
  with error correction M.
- **Older links**: the pre-release `#c=<base64url>` links are not supported (removed in
  v0.7.0); `runCourseFromHash` refuses them as `unreadable`.
- The QR library stays in the apps. The test vectors in `test/run.test.mjs` are shared
  with the apps.

### Compatibility rules for course links

Printed QR codes live for months, so the link format only ever grows:

- Compatibility is guaranteed from the v0.6.0 format onwards: every change must keep
  decoding all links and payloads of that format. Earlier pre-release formats (`#c=`
  links) are not supported.
- New data is added only additively. Data a reader can do without goes in a new type of
  optional field after the finish (since v0.42.0): each field is a type (varint, 1 or more),
  a length in bytes and the data, and readers skip types they do not know. Data a reader
  must understand to get the course right needs a new version byte or a new flag, which
  older readers refuse cleanly (`newer-version` / `unreadable`). Existing bytes and field
  types are never reinterpreted.
- Readers before v0.42.0 (and the watch app before it reads optional fields) refuse any
  optional field. Write the first one only once those readers are rare.
- The payload alphabet, the packing (two bytes as three characters), the coordinate
  resolution (1e-5 degrees) and the link prefixes never change.
- `test/run-frozen.test.mjs` pins exact payloads to exact decoded courses. Its vectors are
  never changed or removed; every new version gets a new vector there.

## Course files from other programs

`orienteering-formats/iof`, `orienteering-formats/purple-pen` and
`orienteering-formats/ocad` read the course files other programs write, and give the courses in the same form as the exchange section
below (a `CourseSet`: a `CourseExchange` whose courses may also carry `family`,
`classNames`, `partlyRead` and `tapedRoutes`), so an app reads every course file the
same way. `orienteering-formats/iof` also writes that form as IOF XML, and reads and writes start
lists.

- **IOF XML CourseData**, versions 3.0 and 2.0.3 (OCAD, Condes, Purple Pen,
  ControlFreak): `readIofCourseData` gives the courses, `version`, `eventName` and
  `unpositioned` (ids of points the file gives no map position; they are at (0, 0)).
  A forked 3.0 course is written as one course per variation with a shared
  `family`; score courses have `order: "free"` and `scores`; marked routes
  (`specialInstruction` TapedRoute / FunnelTapedRoute) are `tapedRoutes`. Positions
  are millimetres on the printed map (`map.metersPerUnit` is the scale over 1000),
  flipped to the exchange rule's y downwards in both versions, with `lat`/`lng` when
  the file has `<Position>`; 2.0.3 files have no positions on the earth. A 3.0 file's
  `<TeamCourseAssignment>`s (a relay's forking: the course each team's runner runs
  per leg, as OCAD, Condes and MeOS write it) are `teamCourses` on the set, each team
  by `bib`, `teamName` and `className` with its `members`' `leg`, `legOrder`,
  `courseName` and `courseFamily`.
- **Writing IOF XML 3.0 CourseData**: `writeIofCourseData(set, options)` writes a
  `CourseSet` as the file timing systems read. Each control's `id` becomes the file's
  `<Id>` (give controls their codes as ids), positions are converted to millimetres at
  `map.scale` and flipped back to the map's y upwards, a forked course becomes one
  course per variation in a `<CourseFamily>`, lengths are the set's or the straight
  line at the scale, `classNames` become `<ClassCourseAssignment>` and `teamCourses`
  become `<TeamCourseAssignment>` (name a variation as written: "`<course> <code>`" in
  the family "`<course>`"). Options:
  `eventName`, `creator`, `createTime`, `mapCorners`. A set written here reads back
  the same.
- **IOF XML StartList**, versions 3.0 and 2.0.3 (Eventor's `/api/starts/event` and
  `/iofxml`): `readIofStartList` gives a `StartList` (the QR film's form, runners with
  `time` "HH:MM:SS" as the file's wall clock, `name`, `club`, `class`, `card`, `start`)
  with `version`; `looksLikeIofStartList` recognises the file. Runners without a start
  time are left out, and relay teams are not read.
- **Writing IOF XML 3.0 StartList**: `writeIofStartList(list, options)` writes a
  `StartList` as the file Eventor's start list import and timing programs read: one
  `<ClassStart>` per class in order of first runner, each runner's `name` split on its
  last word into given and family name (`splitRunnerName`), `club` as the organisation,
  `card` as `<ControlCard>`, and `course` and `start` at class level when the class's
  runners share them. Start times are the list's clock times on `options.date` (else
  `competition.date`, else today) with `options.utcOffsetMinutes` (else the computer's
  offset on that day). `creator`, `createTime` and `eventId` (Eventor's event id, as
  `<Event><Id>`) are the other options. Eventor matches runners without an Eventor id
  on name and club, and classes on their names, so the file's class names must be
  Eventor's. A list written here reads back the same.
- **Writing IOF XML 3.0 ResultList** (since v0.23.0): `writeIofResultList(list, options)`
  writes a `ResultList` (the event's `name`, `date`, `endDate` and `organiser`; classes
  with an optional course `name`, `lengthMeters`, `climbMeters` and `numberOfControls`;
  runners with `name`, `club`, `status` as IOF's `ResultStatus`, `position`, `time` and
  `timeBehind` in seconds, `startTime` and `finishTime` in ms since 1970, `score` and
  `penalty` on score courses, `splits` as control codes with seconds from the start, and
  `card`) as the file Eventor, MeOS, WinSplits and Livelox import. Nothing is ranked or
  worked out: places, times and statuses are written as given, classes and runners in
  the given order, and classes without runners are left out. A split without a time is
  `status="Missing"`; `complete: false` writes `status="Snapshot"`. Start and finish are
  written with the offset of `options.timeZone` (an IANA name), else in UTC. `creator`
  and `createTime` are the other options. The output validates against IOF.xsd 3.0.
- **Purple Pen** (.ppen): `readPurplePen` gives the courses, `title` and `mapFileName`.
  Purple Pen has no positions on the earth; an app that needs them reads the named
  map's georeference with `orienteering-formats/map` and converts the millimetres. A
  forked course is read along its first variation and marked `partlyRead`. A start or
  finish with a `<code>` gets it as its `label` ("S" or "M" without one). A file with
  no courses is refused as `empty`, unless `{ allowNoCourses: true }` asks for its
  points alone, e.g. a file that only places start points. `specials` (since v0.43.0)
  has what the course setter drew besides the controls, in the shape of OCAD's
  `specials` (millimetres, y downwards, on all courses or on `courses`): the same kinds,
  and Purple Pen's free `line`, `rectangle` and `ellipse`, with their `color` (as
  `#rrggbb`, converted from Purple Pen's CMYK; absent for the course purple), `lineWidth`,
  `lineKind`, `gapSize` and `dashSize`; a text has its two box corners, `font` and
  `color`. Images are not read. A course with no controls is kept, e.g. one that only
  shows drawings.
- **Writing Purple Pen** (since v0.29.0): `writePurplePen(set, options)` writes a
  `CourseSet` in millimetres (`options.scale`) as a .ppen that `readPurplePen` reads back
  the same, in the form Purple Pen 3.5 writes: every finish gets its finish symbol (Purple
  Pen crashes without one), a forked course becomes one course per variation, and
  `options.layout` (an OCAD file's specials, print area and scale, description cell and
  position, control descriptions and course symbol sizes, as `readOcadCourses` gives them)
  is written as Purple Pen's own. Without a print scale it picks the largest common one at
  which the courses fit on A4, and without placed descriptions it puts them right of the
  courses. What did not fit, or was chosen, comes back as typed `notes` for the app to tell
  the user. `title`, `mapFileName`, `creator` and `descriptionLang` are the other options.
- **OCAD course-setting files** (.ocd, since v0.26.0): `readOcadCourses(bytes)` gives the
  courses of a file made in OCAD's course setting mode (OCAD 10 to 2018), with
  `backgroundMaps` (the background maps' file names, the course map first). Positions
  are millimetres on the map, y downwards, as from Purple Pen, and `map` has the scale
  and, when OCAD names a grid this package converts, the `georeference`, so the
  controls can be placed on the earth without the background map. A course that ends
  at a start gets a finish there (`finish:<start>`). The other course-setting objects
  are `specials` (out-of-bounds and dangerous areas, boundaries, crossing points, first
  aid, water, registration marks, white-out, the descriptions' corner and texts, the
  course and event name as `field`), each on all courses or on `courses`; `printScale`,
  `printArea` (the print window) and `descriptionCellMm` come from the file's print and
  course-setting settings, and `courseSymbols` gives the control circle's and course
  line's sizes in millimetres on the map. `descriptions` (since v0.28.0) has the control descriptions
  as IOF 2004 symbols per column, as Purple Pen writes them (`{ D: "1.9", G: "11.1N" }`);
  `iofDescriptionRef` turns one of OCAD's codes (`11.101`) into such a symbol. Forked and relay courses are not
  read, nor OCAD's stored climb and length; lengths are along straight legs. An
  ordinary map, or a course file from OCAD 8 or 9, is refused as `empty`;
  `looksLikeOcad` recognises the file by its first bytes.
- `isForkedCourse(set, course)` says whether a course is forked in any of these ways.
- `joinCourseFamilies(set)` joins the courses of a 3.0 `family` into one forked course
  with `variations` (named after the family, id `family:<family>`, each variation coded
  by its course's name without the family's: "Stafett A" is "A"), the form ControlFreak
  files and 2.0.3 have, and gives each `teamCourses` member its `courseId` and
  `variationCode`.
- `decodeXmlBytes` turns a file's bytes into text by the encoding it declares (older
  files are often ISO-8859-1), and `looksLikeIofCourseData` / `looksLikePurplePen`
  recognise a file by its content.
- Errors are `FormatError`s: `unreadable` (broken XML), `wrong-format` (not that kind
  of file) and `empty` (no courses, no runners, or nothing to write). The readers use
  the browser's `DOMParser`; pass `parseXml` (e.g. from `@xmldom/xmldom`) where there
  is none.

```ts
import { decodeXmlBytes } from "orienteering-formats";
import { looksLikeIofCourseData, readIofCourseData } from "orienteering-formats/iof";
import { looksLikePurplePen, readPurplePen } from "orienteering-formats/purple-pen";
import { readOcadCourses } from "orienteering-formats/ocad";

const ocad = readOcadCourses(new Uint8Array(await ocdFile.arrayBuffer()));

const text = decodeXmlBytes(new Uint8Array(await file.arrayBuffer()));
const set = looksLikePurplePen(text) ? readPurplePen(text) : readIofCourseData(text);
set.courses[0]?.controls; // control ids, start to finish, as in the exchange section
```

## Map files

`orienteering-formats/map` reads the map files ControlFreak opens and draws them as SVG:
OCAD (`.ocd`, versions 8–2018) and OpenOrienteering Mapper (`.omap`, `.xmap`). It
is a separate entry point, so an app that only reads `.cfpack` files does not bundle it.

```ts
import { MapError, mapSvgMarkup, readMapFile } from "orienteering-formats/map";

try {
  const drawing = readMapFile(map.bytes, map.name); // e.g. the map from a .cfpack
  drawing.viewBox;      // "minX minY width height", in map units
  drawing.innerMarkup;  // the SVG content, without <svg>
  drawing.scale;        // e.g. 10000
  drawing.georef;       // where the map lies on earth, or null
  const svg = mapSvgMarkup(drawing); // a whole SVG document
} catch (e) {
  if (e instanceof MapError) e.code; // "unsupported-file" | "not-ocad" | "ocad-version" | ...
}
```

- **Templates** (since v0.30.0). `drawing.templates` lists the other files an
  OpenOrienteering Mapper map is shown with, such as a base map under a layer of ski
  tracks: file name, kind (`map`, `image`), whether it lies under or over the map,
  whether it is shown, and the matrix that places it (`templateToMap`, millimetres to
  millimetres for a map). The files themselves are not in the `.omap`; the app has to
  get them. `readOmapTemplates(doc)` reads them from a parsed file. Always empty for
  OCAD.
- **`readMapPlacement`** (since v0.26.0) gives the same `format`, `scale`,
  `scaleFromFile`, `metersPerUnit` and `georef` without drawing the map; for an OCAD
  file only the header and settings are read, so a large map takes no time.
- **A corrected georeference written back** (since v0.31.0).
  `withOcadGeoreferencePlace(buffer, place)` and `withOmapGeoreferencePlace(xml, place,
  metersPerUnit)` give the same map file with only its place on earth changed: `place` is
  `{ easting, northing, grivationDeg }`, the origin in the grid and the grivation as in
  `MapGeoreference`. OCAD: the scale string (record type 1039) gets new `x`, `y` and `a`,
  every other field kept; it is written where it was when it fits, else at the end of the
  file. Mapper: the map's reference point stays, the projected one moves so that the
  origin lands on `place`, the grivation is set (a declination moves as much) and the
  reference point in degrees follows. Reading the result gives `place` back.
- **The SVG's units are the map file's own**, x to the right and y downwards: the same
  coordinates as the controls in the exchange section below. A course drawn in the same
  `viewBox` lands on the map without conversion.
- **What is drawn.** Point, line, area (with holes, hatching and patterns) and text
  symbols. Lines have the ends and corners the symbol says (OCAD since v0.36.0). Since
  v0.37.0, in OCAD and `.omap` files alike: dashes are laid one by one, so that a line
  ends with a dash and the dashes fit the corner and dash points the mapper set; the
  symbols along a line (a cliff's tags, a fence's ticks, dotted boundaries, pylons);
  pointed ends; and dashed side lines. Dashes are pieces of the path, not a
  `stroke-dasharray`. Since v0.38.0 short dashed lines in OCAD files get the gap OCAD
  gives them (a form line of 2 mm was drawn solid), checked against maps exported from
  OCAD. Not drawn: OCAD's tapering lines, its hidden side lines on part of
  a double line, and text along a line.
- **`.omap` files need a `DOMParser`.** Browsers have one; elsewhere pass `parseXml`
  (e.g. from `@xmldom/xmldom`).
- The entry point also exports the lower-level readers ControlFreak uses: the parsed
  OCAD map (`parseOcadFile`, `renderMapSvg`), cropping (`cropOcad`, `cropOmapXml`) and
  conversion between map and earth coordinates (`mapToWgs84`, `wgs84ToMap`).
- **A parsed `.omap`.** `parseOmapModel(doc)` gives the colours, symbols and objects of
  an OpenOrienteering Mapper file as plain data (`OmapModel`), in the file's units. Each
  symbol has an `appearance` string, the canonical JSON of its definition with colours
  by name: two symbols with the same string look the same, so maps can be compared.
- **Tests** can build small OCAD files with `OcdFileBuilder` from
  `orienteering-formats/map-testing`.

## The exchange section

`exchange` is the part of the file other apps read. It is optional: files from before
v0.2.0 have none, and the readers then give `exchange: null`. The types are in
`src/exchange.ts`; the readers check every field and drop entries they cannot use.

```ts
type CourseExchange = {
  map?: {
    scale?: number;          // map scale denominator, e.g. 10000
    metersPerUnit?: number;  // ground metres per map unit
    georeference?: {         // absent for maps without a known grid
      easting: number; northing: number; grivationDeg: number;
      projection: {          // transverse Mercator (UTM, SWEREF 99 TM, ...)
        centralMeridian: number; latitudeOfOrigin: number; scaleFactor: number;
        falseEasting: number; falseNorthing: number;
        ellipsoid: { a: number; f: number };
      };
    };
  };
  controls: {
    id: string;                                       // referred to by courses; not a punch code
    kind: "start" | "control" | "crossing" | "finish";
    codes: number[];                                  // punch codes; [] for start, finish, crossing
    label?: string;                                   // e.g. "S1", "M1"
    x: number; y: number;                             // map units, x right, y down
    lat?: number; lng?: number;                       // WGS84, when georeferenced
  }[];
  courses: {
    id: string;                     // stable between saves
    name: string;
    order: "fixed" | "free";        // "free" for score courses
    controls: string[];             // control ids, start to finish
    lengthMeters?: number;
    climbMeters?: number;
    printScale?: number;
    scores?: Record<string, number>;  // points per control id (score courses)
    timeLimitMinutes?: number;      // score courses: whole minutes, 0 = no limit (v0.25.0)
    penaltyPerMinute?: number;      // score courses: points off per started minute over (v0.25.0)
    variations?: { code: string; controls: string[]; lengthMeters?: number }[];
  }[];
};
```

- **Coordinates** are in the map file's own units, as ControlFreak draws the map:
  x to the right, y downwards. Metres from the map's origin are
  `east = x * metersPerUnit` and `north = -y * metersPerUnit`.
- **Start and finish** are points of their own. Courses that share a start code and
  position share the point.
- **Crossing points** (`kind: "crossing"`) are part of the course order but are not
  punched.
- **Forked courses** list every variation in `variations`; `controls` is then the first
  variation.
- **Every control** is listed, also those not yet used by any course.
- **Classes** are not in the section: ControlFreak does not know them. They may be added
  later as an optional field.

Example:

```json
{
  "map": { "scale": 10000, "metersPerUnit": 0.1 },
  "controls": [
    { "id": "c1", "kind": "control", "codes": [31], "x": 1000, "y": 2000 },
    { "id": "c2", "kind": "control", "codes": [32], "x": 3000, "y": 2500 },
    { "id": "c3", "kind": "control", "codes": [33], "x": 2000, "y": 4000 },
    { "id": "c4", "kind": "crossing", "codes": [], "x": 4000, "y": 4500 },
    { "id": "c5", "kind": "control", "codes": [35], "x": 5000, "y": 3000 },
    { "id": "start1", "kind": "start", "codes": [], "label": "S1", "x": 0, "y": 0 },
    { "id": "finish1", "kind": "finish", "codes": [], "label": "M1", "x": 6000, "y": 6000 }
  ],
  "courses": [
    {
      "id": "1", "name": "Bana 1", "order": "fixed",
      "controls": ["start1", "c1", "c4", "c5", "finish1"],
      "lengthMeters": 1111, "climbMeters": 45, "printScale": 10000
    },
    {
      "id": "2", "name": "Bana 2 gafflad", "order": "fixed",
      "controls": ["start1", "c1", "c2", "c5", "finish1"],
      "lengthMeters": 2300, "printScale": 7500,
      "variations": [
        { "code": "A", "controls": ["start1", "c1", "c2", "c5", "finish1"], "lengthMeters": 952 },
        { "code": "B", "controls": ["start1", "c1", "c3", "c5", "finish1"], "lengthMeters": 1080 }
      ]
    }
  ]
}
```

## Rules for changes

- **Files are kept for years.** A new version must still read every file that an older
  version could read.
- **Versions follow semver.**
  - Patch (0.1.x): fixes.
  - Minor (0.x.0): additions.
  - Breaking changes need a new major version and a migration note in the README.
- **`dist/` is committed.** Apps install this package straight from GitHub, and package
  managers do not build dependencies. Run `npm run build` and commit `dist/` together
  with the source.
- **Release by tagging:** `git tag vX.Y.Z && git push origin vX.Y.Z`. Then update the
  version in each app on its own branch and test it before merging.
- **Never put secrets, keys or user data** in this repository; it is public.

## License

MIT, see `LICENSE`.
