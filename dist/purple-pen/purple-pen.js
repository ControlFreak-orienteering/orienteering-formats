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
import { FormatError } from "../errors.js";
import { childElement, childElements, childText, numberOf, parseXmlRoot, positiveNumberOf, } from "../xml.js";
/** Purple Pen point kinds as exchange kinds. Map issue and exchange points are skipped. */
const KINDS = {
    start: "start",
    normal: "control",
    finish: "finish",
    "crossing-point": "crossing",
};
/** Purple Pen's special object kinds as the kinds read. Others (images) are skipped. */
const SPECIAL_KINDS = {
    boundary: "boundary",
    "optional-crossing-point": "crossing",
    "out-of-bounds": "out-of-bounds",
    "dangerous-area": "dangerous",
    "forbidden-route": "forbidden-route",
    "first-aid": "first-aid",
    water: "water",
    "registration-mark": "registration-mark",
    "white-out": "white-out",
    descriptions: "descriptions",
    text: "text",
    line: "line",
    rectangle: "rectangle",
    ellipse: "ellipse",
};
const LINE_KINDS = ["single", "double", "dashed"];
/** Whether XML text looks like a Purple Pen file (checks the root element only). */
export function looksLikePurplePen(xml) {
    return xml.slice(0, 500).includes("<course-scribe-event");
}
/**
 * Reads a Purple Pen (.ppen) file.
 *
 * @param xml - The file's text; see `decodeXmlBytes` for getting it from bytes.
 * @throws {FormatError} `unreadable` for broken XML, `wrong-format` when the root is
 *   not `course-scribe-event`, and `empty` when the file has no courses (unless
 *   `allowNoCourses`).
 */
export function readPurplePen(xml, options = {}) {
    const root = parseXmlRoot(xml, options.parseXml);
    if (root.localName !== "course-scribe-event")
        throw new FormatError("wrong-format");
    const event = childElement(root, "event");
    const mapElement = childElement(event ?? root, "map");
    const scale = positiveNumberOf(mapElement?.getAttribute("scale"));
    const mapText = (mapElement?.textContent ?? "").trim();
    const mapFileName = mapText.split(/[\\/]/).pop() ?? "";
    // Points, with their positions for the length calculation.
    const positions = new Map();
    const controls = [];
    for (const element of childElements(root, "control")) {
        const id = element.getAttribute("id");
        const kind = KINDS[element.getAttribute("kind") ?? ""];
        if (!id || !kind || positions.has(id))
            continue;
        const location = childElement(element, "location");
        const x = numberOf(location?.getAttribute("x")) ?? 0;
        // Purple Pen counts y upwards; the exchange rule is y downwards.
        const y = -(numberOf(location?.getAttribute("y")) ?? 0);
        positions.set(id, { x, y });
        const codeText = childText(element, "code").trim();
        const code = numberOf(codeText);
        controls.push({
            id,
            kind,
            codes: kind === "control" && code !== undefined && Number.isInteger(code) && code > 0 ? [code] : [],
            ...(kind === "start"
                ? { label: codeText || "S" }
                : kind === "finish"
                    ? { label: codeText || "M" }
                    : {}),
            x,
            y,
        });
    }
    const courseControls = new Map();
    for (const element of childElements(root, "course-control")) {
        const id = element.getAttribute("id");
        if (id && !courseControls.has(id))
            courseControls.set(id, element);
    }
    // Courses in the order Purple Pen shows them, when the file says it.
    const courseElements = childElements(root, "course")
        .map((element, index) => ({ element, index, order: numberOf(element.getAttribute("order")) }))
        .sort((a, b) => (a.order ?? a.index) - (b.order ?? b.index) || a.index - b.index)
        .map((c) => c.element);
    if (courseElements.length === 0 && !options.allowNoCourses)
        throw new FormatError("empty");
    const courses = courseElements.map((element, index) => {
        const name = childText(element, "name");
        const options = childElement(element, "options");
        const score = element.getAttribute("kind") === "score";
        // Walk the linked list of course-controls from the first to the end, following
        // `next`, which goes along the first variation of a fork.
        const sequence = [];
        let scores;
        let forked = false;
        let currentId = childElement(element, "first")?.getAttribute("course-control") ?? null;
        const visited = new Set();
        while (currentId && !visited.has(currentId)) {
            visited.add(currentId);
            const courseControl = courseControls.get(currentId);
            if (!courseControl)
                break;
            if (courseControl.getAttribute("variation"))
                forked = true;
            const pointId = courseControl.getAttribute("control") ?? "";
            if (positions.has(pointId)) {
                sequence.push(pointId);
                const points = numberOf(courseControl.getAttribute("points"));
                if (score && points !== undefined && points > 0 && !(scores && pointId in scores)) {
                    (scores ??= {})[pointId] = points;
                }
            }
            currentId = childElement(courseControl, "next")?.getAttribute("course-control") ?? null;
        }
        const typedLength = positiveNumberOf(options?.getAttribute("course-length"));
        const lengthMeters = typedLength ?? straightLength(sequence, positions, scale);
        // Purple Pen writes -1 when no climb is set.
        const climb = numberOf(options?.getAttribute("climb"));
        return {
            id: element.getAttribute("id") || name || `course${index + 1}`,
            name,
            order: score ? "free" : "fixed",
            controls: sequence,
            ...(lengthMeters !== undefined ? { lengthMeters } : {}),
            ...(climb !== undefined && climb >= 0 ? { climbMeters: climb } : {}),
            ...(scores ? { scores } : {}),
            ...(forked ? { partlyRead: true } : {}),
        };
    });
    return {
        title: childText(event, "title"),
        mapFileName,
        specials: readSpecials(root),
        // Locations are millimetres on the map at the stated scale.
        ...(scale ? { map: { scale, metersPerUnit: scale / 1000 } } : {}),
        controls,
        courses,
    };
}
/** The file's special objects, see `PurplePenSpecial`. */
function readSpecials(root) {
    const specials = [];
    for (const element of childElements(root, "special-object")) {
        const kind = SPECIAL_KINDS[element.getAttribute("kind") ?? ""];
        if (!kind)
            continue;
        // Purple Pen counts y upwards, like the controls.
        const points = childElements(element, "location").map((location) => ({
            x: numberOf(location.getAttribute("x")) ?? 0,
            y: 0 - (numberOf(location.getAttribute("y")) ?? 0),
        }));
        if (points.length === 0)
            continue;
        const special = { kind, points };
        const angle = numberOf(element.getAttribute("orientation"));
        if (kind === "crossing" && angle !== undefined)
            special.angle = angle;
        if (kind === "text") {
            const text = childText(element, "text");
            special.text = text;
            if (text === "$(CourseName)")
                special.field = "course-name";
            else if (text === "$(EventTitle)")
                special.field = "event-name";
            const font = childElement(element, "font");
            if (font?.getAttribute("name")) {
                special.font = {
                    name: font.getAttribute("name"),
                    bold: font.getAttribute("bold") === "true",
                    italic: font.getAttribute("italic") === "true",
                };
            }
        }
        const appearance = childElement(element, "appearance");
        if (appearance &&
            (kind === "text" || kind === "line" || kind === "rectangle" || kind === "ellipse")) {
            const color = colorOf(appearance.getAttribute("color"));
            if (color)
                special.color = color;
            if (kind !== "text") {
                const width = positiveNumberOf(appearance.getAttribute("line-width"));
                if (width !== undefined)
                    special.lineWidth = width;
                const lineKind = LINE_KINDS.find((k) => k === appearance.getAttribute("line-kind"));
                if (lineKind)
                    special.lineKind = lineKind;
                const gap = positiveNumberOf(appearance.getAttribute("gap-size"));
                if (gap !== undefined && lineKind && lineKind !== "single")
                    special.gapSize = gap;
                const dash = positiveNumberOf(appearance.getAttribute("dash-size"));
                if (dash !== undefined && lineKind === "dashed")
                    special.dashSize = dash;
                const radius = positiveNumberOf(appearance.getAttribute("corner-radius"));
                if (radius !== undefined && kind === "rectangle")
                    special.cornerRadius = radius;
            }
        }
        const courses = childElement(element, "courses");
        if (courses && courses.getAttribute("all") !== "true") {
            special.courses = [
                ...new Set(childElements(courses, "course")
                    .map((c) => c.getAttribute("course") ?? "")
                    .filter((id) => id !== "")),
            ];
        }
        specials.push(special);
    }
    return specials;
}
/**
 * A Purple Pen colour as `#rrggbb`: `black`, or CMYK as four fractions ("0,1,1,0" is red).
 * Undefined for the course purple (`purple`, `upper-purple`, `lower-purple`) and for
 * anything else, so the drawing keeps the course's colour.
 */
function colorOf(value) {
    const text = (value ?? "").trim().toLowerCase();
    if (text === "black")
        return "#000000";
    const parts = text.split(",").map((p) => Number(p));
    if (parts.length !== 4 || parts.some((p) => !Number.isFinite(p) || p < 0 || p > 1))
        return undefined;
    const [c, m, y, k] = parts;
    const channel = (v) => Math.round(255 * (1 - v) * (1 - k))
        .toString(16)
        .padStart(2, "0");
    return `#${channel(c)}${channel(m)}${channel(y)}`;
}
/**
 * Course length along straight legs, in whole metres.
 *
 * @param sequence - Point ids from start to finish.
 * @param positions - Point positions in millimetres on the map.
 * @param scale - Map scale denominator; without it no length can be computed.
 */
function straightLength(sequence, positions, scale) {
    if (!scale || sequence.length < 2)
        return undefined;
    let millimetres = 0;
    for (let i = 1; i < sequence.length; i++) {
        const a = positions.get(sequence[i - 1]);
        const b = positions.get(sequence[i]);
        if (a && b)
            millimetres += Math.hypot(b.x - a.x, b.y - a.y);
    }
    // 1 mm on a 1:10 000 map is 10 m on the ground.
    return Math.round((millimetres * scale) / 1000);
}
