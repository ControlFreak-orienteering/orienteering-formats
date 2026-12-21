/**
 * Reads courses from Purple Pen files (.ppen).
 *
 * Purple Pen (purplepen.golde.org) is a free course-setting program. Its project file
 * is XML with the root `<course-scribe-event>`. The parts read here:
 *
 * - `<event><title>` and `<map scale="15000">karta.ocd</map>`: the event's name, the
 *   map's scale and the map file the courses were set on.
 * - `<control id kind>` with `<code>` and `<location x y>`: the points. `kind` is
 *   `start`, `normal`, `finish`, `crossing-point`, `map-issue` or `map-exchange`.
 *   Locations are millimetres on the map with y upwards, from the map file's origin.
 *   A start or finish with a `<code>` keeps it as its label, e.g. a start named after
 *   the route that begins there; without one the label is "S" or "M".
 * - `<course id kind order>` with `<name>`, `<first course-control>` and
 *   `<options climb course-length>`. `kind` is `normal` or `score`.
 * - `<course-control id control points>` with `<next course-control>`: a linked list
 *   from the course's first course-control to its finish.
 * - `<special-object id kind>` with `<location x y>`s, `<text>`, `<font>`, `<appearance>`
 *   and `<courses>`: what the course setter drew besides the controls, see
 *   `PurplePenSpecial` (since v0.43.0).
 *
 * A `.ppen` has no positions on the earth. Where the map lies is in the map file it
 * names, so an app that needs `lat`/`lng` reads that map's georeference (see
 * `orienteering-formats/map`) and converts the millimetres.
 *
 * Purple Pen does not store course lengths unless the course setter typed one in; it
 * computes them from the control positions. This reader does the same with straight
 * legs, so lengths can differ slightly from Purple Pen's when legs are bent around
 * obstacles.
 *
 * Forked courses (`variation="fork"` or `"loop"` on course-controls) are read along
 * their first variation only and marked `partlyRead`, so the app can tell the user.
 *
 * The format was studied from Purple Pen's documentation and sample files; no Purple
 * Pen code is used.
 */
import type { CourseSet } from "../courses.js";
import type { OcadSpecialKind } from "../ocad/courses.js";
import { type XmlParse } from "../xml.js";
/** The courses of a Purple Pen file, with what the file says about itself. */
export type PurplePenCourses = CourseSet & {
    /** The event's title, or "" when the file has none. */
    title: string;
    /** The map file's name as the file gives it, without directories; "" when unknown. */
    mapFileName: string;
    /** What the course setter drew besides the controls, in the file's order (since v0.43.0). */
    specials: PurplePenSpecial[];
};
/**
 * The kinds of special objects read: the kinds an OCAD course file has, and Purple Pen's
 * own free drawings, `line`, `rectangle` and `ellipse`. Images are not read.
 */
export type PurplePenSpecialKind = OcadSpecialKind | "line" | "rectangle" | "ellipse";
/**
 * A special object of a Purple Pen file: anything on the courses that is not a control.
 * The shape is `OcadSpecial`'s, so both kinds of course file can be handled alike, with
 * what Purple Pen adds about how a drawing looks.
 */
export type PurplePenSpecial = {
    kind: PurplePenSpecialKind;
    /**
     * Millimetres on the map, y downwards, in the file's order: one point for points, the
     * corners for lines and areas, and for a text, rectangle or ellipse two opposite corners
     * of its box, the top left first for a text.
     */
    points: {
        x: number;
        y: number;
    }[];
    /** Degrees, counter-clockwise, for a turned optional crossing point. */
    angle?: number;
    /** A text object's text, as written; see `field` for the ones Purple Pen fills in. */
    text?: string;
    /** A text object that Purple Pen fills in itself: the course's name or the event's title. */
    field?: "course-name" | "event-name";
    /** A text's font, as the file names it. */
    font?: {
        name: string;
        bold: boolean;
        italic: boolean;
    };
    /**
     * The colour of a line, rectangle, ellipse or text, as `#rrggbb`. Absent for the course
     * purple, which is where Purple Pen draws everything without a colour of its own.
     * Purple Pen stores colours as CMYK; they are converted without a colour profile.
     */
    color?: string;
    /** The width of a line, rectangle's or ellipse's outline, in millimetres on the map. */
    lineWidth?: number;
    /** How a line, rectangle or ellipse is drawn (Purple Pen's `line-kind`). */
    lineKind?: "single" | "double" | "dashed";
    /** The gap between a double line's two lines, or between a dashed line's dashes, in mm. */
    gapSize?: number;
    /** A dashed line's dashes, in millimetres. */
    dashSize?: number;
    /** A rectangle's rounded corners' radius, in millimetres. */
    cornerRadius?: number;
    /** The ids of the courses it is on (`CourseSetCourse.id`); absent when it is on all of them. */
    courses?: string[];
};
/** Options for `readPurplePen`. */
export type ReadPurplePenOptions = {
    /** How the XML is parsed; the browser's `DOMParser` when not given. */
    parseXml?: XmlParse;
    /**
     * Read a file without courses too, e.g. one that only places start points, giving
     * its points and no courses. Without it such a file is refused as `empty`.
     */
    allowNoCourses?: boolean;
};
/** Whether XML text looks like a Purple Pen file (checks the root element only). */
export declare function looksLikePurplePen(xml: string): boolean;
/**
 * Reads a Purple Pen (.ppen) file.
 *
 * @param xml - The file's text; see `decodeXmlBytes` for getting it from bytes.
 * @throws {FormatError} `unreadable` for broken XML, `wrong-format` when the root is
 *   not `course-scribe-event`, and `empty` when the file has no courses (unless
 *   `allowNoCourses`).
 */
export declare function readPurplePen(xml: string, options?: ReadPurplePenOptions): PurplePenCourses;
