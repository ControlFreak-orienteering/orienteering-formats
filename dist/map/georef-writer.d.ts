/** Where the map lies: the grid coordinates of its origin and its grivation (degrees). */
export interface GeoreferencePlace {
    easting: number;
    northing: number;
    grivationDeg: number;
}
/**
 * The OCAD file with its scale/georeferencing string (record type 1039) moved to `place`:
 * `x` and `y` (the origin in the grid) and `a` (the grivation in degrees) are rewritten and
 * every other field kept. The string is written where it is when it fits, and otherwise at
 * the end of the file, with its index entry pointed there.
 *
 * @throws Error when the file has no scale string.
 */
export declare function withOcadGeoreferencePlace(buffer: ArrayBuffer, place: GeoreferencePlace): Uint8Array;
/**
 * The Mapper file with its georeferencing moved to `place`. Mapper keeps the georeference as
 * a reference point on the map (`<georeferencing><ref_point>`, in mm) and where it lies in the
 * grid (`<projected_crs><ref_point>`); the map's own point stays, and its grid point is moved
 * so that the map's origin lands on `place.easting`/`northing`, as `parseGeoreferencing` reads
 * it. The grivation is set, a declination is moved as much as the grivation, and the reference
 * point in degrees (`<geographic_crs>`) follows the grid point.
 *
 * @param metersPerUnit - Metres on the ground per map unit (1/1000 mm), as when reading the map.
 * @throws Error when the file has no projected reference point.
 */
export declare function withOmapGeoreferencePlace(xml: string, place: GeoreferencePlace, metersPerUnit: number): string;
