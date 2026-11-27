/**
 * The templates of an OpenOrienteering Mapper map: other files Mapper shows with the
 * map, such as a base map under a layer of ski tracks, or an aerial photo to draw from.
 *
 * Mapper stores each template as a reference to its file and where it lies on the map.
 * The files themselves are not in the `.omap`; an app that wants to show a template has
 * to be given the file separately.
 *
 * In the file:
 *
 *     <templates count="2" first_front_template="1">
 *       <template type="TemplateMap" name="Base.ocd" path="C:/…/Base.ocd" relpath="Base.ocd">
 *         <transformations>
 *           <matrix role="template_to_map" n="3" m="3"> 9 × <element value="…"/> </matrix>
 *           …
 *         </transformations>
 *       </template>
 *       …
 *     </templates>
 *     <view> … <map_view> <templates> <ref template="0" visible="true" opacity="1"/> …
 *
 * Templates before `first_front_template` are drawn under the map, the rest over it.
 * The `template_to_map` matrix takes template coordinates to map coordinates, row by
 * row. For a map template both are millimetres on the printed map, y down; for an image
 * the template's are its pixels. A template marked `georef="true"` is placed by its own
 * georeferencing instead, and its matrix is not to be trusted.
 */

import { childByTag, childrenByTag, findByTag, num } from "./omap.js";

/** What kind of file a template is. */
export type MapTemplateKind =
  /** Another map file (`TemplateMap`: .ocd, .omap, .xmap). */
  | "map"
  /** An image (`TemplateImage`). */
  | "image"
  /** Anything else Mapper knows, e.g. a GPS track or a PDF. */
  | "other";

/**
 * An affine transformation in SVG's order: a point (x, y) goes to
 * (a·x + c·y + e, b·x + d·y + f).
 */
export type AffineMatrix = [a: number, b: number, c: number, d: number, e: number, f: number];

/** A template of an OpenOrienteering Mapper map. */
export type MapTemplate = {
  /** What kind of file it is. */
  kind: MapTemplateKind;
  /** Mapper's own name for the template type, e.g. `TemplateMap`. */
  type: string;
  /** The file's name, e.g. "Base.ocd". */
  name: string;
  /** The file's path on the computer that saved the map. Information only. */
  path: string;
  /** The file's path relative to the map file, when Mapper knew it. May be empty. */
  relpath: string;
  /**
   * Template coordinates to map coordinates (see the file comment for the units), or
   * `null` when the file has no usable matrix.
   */
  templateToMap: AffineMatrix | null;
  /** Placed by its own georeferencing rather than by `templateToMap`. */
  georeferenced: boolean;
  /** Drawn over the map rather than under it. */
  front: boolean;
  /** Shown in the map's saved view. */
  visible: boolean;
  /** Opacity in the map's saved view, 0–1. */
  opacity: number;
};

const KINDS: Record<string, MapTemplateKind> = {
  TemplateMap: "map",
  TemplateImage: "image",
};

/**
 * The templates of a parsed `.omap`/`.xmap` document, in the file's order (bottom to
 * top). A map without templates gives an empty list.
 *
 * @param doc - The parsed XML, as given to `renderOmap`.
 */
export function readOmapTemplates(doc: Document): MapTemplate[] {
  const lists = findByTag(doc, "templates");
  const list = lists.find((el) => childrenByTag(el, "template").length > 0);
  if (!list) return [];
  const templates = childrenByTag(list, "template");
  const firstFront = num(list, "first_front_template", templates.length);
  const refs = viewRefs(lists);
  return templates.map((el, index) => {
    const type = el.getAttribute("type") ?? "";
    const ref = refs.get(index);
    return {
      kind: KINDS[type] ?? "other",
      type,
      name: el.getAttribute("name") ?? "",
      path: el.getAttribute("path") ?? "",
      relpath: el.getAttribute("relpath") ?? "",
      templateToMap: templateToMap(el),
      georeferenced: el.getAttribute("georef") === "true",
      front: index >= firstFront,
      // Mapper writes `visible` only when it is true.
      visible: ref ? ref.getAttribute("visible") === "true" : true,
      opacity: ref ? Math.min(1, Math.max(0, num(ref, "opacity", 1))) : 1,
    };
  });
}

/** The saved view's `<ref>` for each template, by index. */
function viewRefs(lists: Element[]): Map<number, Element> {
  const refs = new Map<number, Element>();
  const view = lists.find((el) => childrenByTag(el, "ref").length > 0);
  if (!view) return refs;
  for (const ref of childrenByTag(view, "ref")) {
    const index = num(ref, "template", -1);
    if (index >= 0 && !refs.has(index)) refs.set(index, ref);
  }
  return refs;
}

function templateToMap(template: Element): AffineMatrix | null {
  const transformations = childByTag(template, "transformations");
  if (!transformations) return null;
  const matrix = childrenByTag(transformations, "matrix").find(
    (m) => m.getAttribute("role") === "template_to_map",
  );
  if (!matrix || num(matrix, "n") !== 3 || num(matrix, "m") !== 3) return null;
  const v = childrenByTag(matrix, "element").map((e) => num(e, "value", NaN));
  if (v.length !== 9 || v.some((x) => !Number.isFinite(x))) return null;
  // Row by row: [v0 v1 v2; v3 v4 v5; v6 v7 v8], the last row 0 0 1.
  const [v0, v1, v2, v3, v4, v5] = v as [number, number, number, number, number, number];
  const m: AffineMatrix = [v0, v3, v1, v4, v2, v5];
  const det = m[0] * m[3] - m[1] * m[2];
  return Math.abs(det) > 1e-12 ? m : null;
}
