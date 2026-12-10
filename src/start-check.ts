/**
 * The start check (avprickning vid starten): what the start officials found at the start,
 * sent back from the start clock to ControlFreak Event when the start is over, typically
 * as a QR film (see `qr-film.ts`), since the start often has no network.
 *
 * The start clock gets its start list from ControlFreak Event (`cf-startlist`, see
 * `start-list.ts`). At the start the officials tick off the runners. What Event needs back
 * is only what differs from its own list: runners who did not start (ej start) and runners
 * who start with another card than the one entered (changed card number). Runners who
 * started as planned are not sent.
 *
 * JSON with a format name and a version, like the start list:
 *
 * ```json
 * {
 *   "format": "cf-startcheck",
 *   "version": 1,
 *   "createdAt": "2026-10-18T11:05:00.000Z",
 *   "competition": { "name": "Vårspringet", "date": "2026-10-18" },
 *   "runners": [
 *     { "id": "4f1c…", "name": "Anna Ek", "class": "D21", "time": "10:02:00",
 *       "card": 123456, "newCard": 2034567 },
 *     { "id": "9a0b…", "name": "Bo Berg", "class": "H21", "time": "10:03:00", "dns": true }
 *   ]
 * }
 * ```
 *
 * - `id` is the runner's id from the start list (`StartListRunner.id`), when the list had
 *   one. The receiver matches on it first, and on name, class and start time when it is
 *   missing (e.g. a list the start clock read from a file).
 * - `name` is required; `class`, `time` ("HH:MM:SS") and `card` are as on the start list,
 *   so the receiver can show what was there and match without an id.
 * - `newCard` is the card number the runner starts with, when it is not `card`.
 * - `dns: true` means the runner did not start.
 * - A row has `newCard`, `dns` or both; rows with neither are left out by the reader.
 *   Later versions only add fields, and readers ignore fields they do not know.
 */

import { FormatError } from "./errors.js";

/** The format's name in the file. */
export const START_CHECK_FORMAT = "cf-startcheck";

/** The version this package writes. */
export const START_CHECK_VERSION = 1;

/** One runner whose start differed from the start list. */
export interface StartCheckRunner {
  /** The runner's id from the start list, when it had one. */
  id?: string;
  name: string;
  /** Class short name as on the start list, e.g. "H21". */
  class?: string;
  /** Start time as on the start list, "HH:MM:SS". */
  time?: string;
  /** Card number as on the start list. */
  card?: number;
  /** The card number the runner actually starts with. */
  newCard?: number;
  /** The runner did not start (ej start). */
  dns?: boolean;
}

/** A start check as written and read. */
export interface StartCheck {
  /** When the check was sent (ISO 8601), on the start clock's device. */
  createdAt: string;
  /** The competition, as on the start list the check was made from. */
  competition: { name: string; date: string };
  runners: StartCheckRunner[];
}

/** A clock time "HH:MM:SS" (or "HH:MM"). */
const CLOCK_TIME = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() !== "" ? v.trim() : undefined;
const cardNumber = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isInteger(v) && v > 0 ? v : undefined;

/**
 * Writes a start check as JSON text, e.g. to send as a QR film.
 *
 * @param check - The check; only runners with `newCard` or `dns` need to be given.
 */
export function writeStartCheck(check: StartCheck): string {
  return JSON.stringify({ format: START_CHECK_FORMAT, version: START_CHECK_VERSION, ...check });
}

/**
 * Reads a start check written by {@link writeStartCheck}, by this or a later version.
 * Rows without a name, or with neither a valid `newCard` nor `dns`, are left out rather
 * than failing the check.
 *
 * @throws {@link FormatError} `wrong-format` if the text is not a start check, or
 *   `unreadable` if it is one but damaged.
 */
export function readStartCheck(json: string): StartCheck {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    throw new FormatError("wrong-format");
  }
  if (!isObject(data) || data["format"] !== START_CHECK_FORMAT) {
    throw new FormatError("wrong-format");
  }
  if (typeof data["version"] !== "number" || !Array.isArray(data["runners"])) {
    throw new FormatError("unreadable");
  }
  const competition = isObject(data["competition"]) ? data["competition"] : {};
  const runners: StartCheckRunner[] = [];
  for (const row of data["runners"]) {
    if (!isObject(row)) continue;
    const name = text(row["name"]);
    const newCard = cardNumber(row["newCard"]);
    const dns = row["dns"] === true;
    if (!name || (newCard === undefined && !dns)) continue;
    const runner: StartCheckRunner = { name };
    const id = text(row["id"]);
    const cls = text(row["class"]);
    const time = text(row["time"]);
    const card = cardNumber(row["card"]);
    if (id) runner.id = id;
    if (cls) runner.class = cls;
    if (time && CLOCK_TIME.test(time)) runner.time = time.length === 5 ? `${time}:00` : time;
    if (card !== undefined) runner.card = card;
    if (newCard !== undefined) runner.newCard = newCard;
    if (dns) runner.dns = true;
    runners.push(runner);
  }
  return {
    createdAt: text(data["createdAt"]) ?? "",
    competition: {
      name: text(competition["name"]) ?? "",
      date: text(competition["date"]) ?? "",
    },
    runners,
  };
}
